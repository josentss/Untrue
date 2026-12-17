import test from 'node:test';
import assert from 'node:assert/strict';
import {AiLimiter,aiConfig,visionConfig,buildMessages,buildVisionPrompt,cleanAnswer,DEFAULT_MODEL,DEFAULT_MAX_TOKENS,FALLBACK_MODEL,DEFAULT_VISION_MODEL,FALLBACK_VISION_MODEL,DEFAULT_VISION_MAX_TOKENS,MAX_QUESTION_CHARS} from '../core/aiPolicy.js';
import {askGemini,geminiUrl,GEMINI_API_BASE} from '../services/gemini.js';
import {askAi,OPENROUTER_URL} from '../services/openrouter.js';
import {createIaCommand,createTextAsk,findImageTarget} from '../commands/ia.js';
import {UtilityError} from '../core/utilityPolicy.js';

const ok=text=>new Response(JSON.stringify({choices:[{message:{content:text}}]}),{status:200});
const fail=(status,message='x')=>new Response(JSON.stringify({error:{message}}),{status});
const silent=()=>{};

test('config: valores por defecto, modelo inválido y límites',()=>{
    const d=aiConfig({});
    assert.deepEqual(d,{apiKey:'',model:DEFAULT_MODEL,maxTokens:DEFAULT_MAX_TOKENS,cooldownMs:10000,dailyLimit:0});
    assert.equal(aiConfig({OPENROUTER_MODEL:'  google/gemma-3-27b-it:free '}).model,'google/gemma-3-27b-it:free');
    for(const bad of ['bad model','x;rm -rf','../x','','a'.repeat(101)])assert.equal(aiConfig({OPENROUTER_MODEL:bad}).model,DEFAULT_MODEL);
    const c=aiConfig({OPENROUTER_API_KEY:' k ',IA_DAILY_LIMIT:'40',IA_COOLDOWN_SECONDS:'30',IA_MAX_TOKENS:'99999'});
    assert.equal(c.apiKey,'k');assert.equal(c.dailyLimit,40);assert.equal(c.cooldownMs,30000);assert.equal(c.maxTokens,DEFAULT_MAX_TOKENS);
    assert.equal(aiConfig({IA_DAILY_LIMIT:'-3'}).dailyLimit,0);
});
test('prompt: pregunta sola, mensaje citado y validaciones',()=>{
    assert.equal(buildMessages('hola')[1].content,'hola');
    const withQuote=buildMessages('','texto citado')[1].content;
    assert.match(withQuote,/texto citado/);assert.match(withQuote,/Explica o responde/);
    assert.throws(()=>buildMessages('',''),UtilityError);
    assert.throws(()=>buildMessages('a'.repeat(MAX_QUESTION_CHARS+1)),/demasiado larga/);
    assert.equal(Array.from(buildMessages('q','😀'.repeat(9000))[1].content).filter(c=>c==='😀').length,4000);
});
test('respuesta: quita <think>, convierte markdown a formato WhatsApp',()=>{
    assert.equal(cleanAnswer('<think>razono</think>\n**Hola** mundo'),'*Hola* mundo');
    assert.equal(cleanAnswer('<think>nunca cierra'),'');
    assert.equal(cleanAnswer('## Título\ntexto'),'*Título*\ntexto');
    assert.equal(cleanAnswer(null),'');
});
test('limitador: enfriamiento por usuario, concurrencia, límite diario y liberación idempotente',()=>{
    let t=Date.UTC(2026,11,10,12);
    const l=new AiLimiter({cooldownMs:10000,dailyLimit:3,maxActive:2,now:()=>t});
    const a=l.acquire('a');
    assert.throws(()=>l.acquire('a'),/Espera 10 s/);
    const b=l.acquire('b');
    assert.throws(()=>l.acquire('c'),/ocupada/);
    a();a();assert.equal(l.active,1);b();
    t+=11000;const a2=l.acquire('a');a2();
    t+=11000;assert.throws(()=>l.acquire('d'),/límite diario/);
    t=Date.UTC(2026,11,11,0,0,1);l.acquire('d')();
});
test('limitador: el mapa de usuarios se mantiene acotado',()=>{
    let t=0;const l=new AiLimiter({cooldownMs:10,maxActive:5000,now:()=>t});
    for(let i=0;i<1500;i++){t+=20;l.acquire('u'+i)();}
    assert.ok(l.last.size<=1001);
});

test('OpenRouter: envía la clave solo al endpoint fijo, sin redirecciones, y devuelve el texto',async()=>{
    let seen;
    const text=await askAi({apiKey:'sk-test',model:'x/y:free',messages:[{role:'user',content:'hi'}],log:silent,fetcher:async(url,init)=>{seen={url,init};return ok('respuesta');}});
    assert.equal(text,'respuesta');
    assert.equal(seen.url,OPENROUTER_URL);
    assert.equal(seen.init.redirect,'error');
    assert.equal(seen.init.headers.Authorization,'Bearer sk-test');
    const body=JSON.parse(seen.init.body);
    assert.equal(body.model,'x/y:free');assert.equal(body.stream,false);assert.equal(body.max_tokens,DEFAULT_MAX_TOKENS);assert.deepEqual(body.reasoning,{effort:'low'});
});
test('OpenRouter: reintenta con openrouter/free si el modelo fijado falla por algo transitorio',async()=>{
    for(const first of [()=>fail(404),()=>fail(503),()=>fail(429,'provider busy'),()=>ok('   '),()=>new Response('no json',{status:200})]){
        const models=[];
        const text=await askAi({apiKey:'k',model:'old/model:free',messages:[],log:silent,fetcher:async(_u,init)=>{
            models.push(JSON.parse(init.body).model);return models.length===1?first():ok('bien');
        }});
        assert.equal(text,'bien');assert.deepEqual(models,['old/model:free',FALLBACK_MODEL]);
    }
});
test('OpenRouter: si el modelo ya es openrouter/free no se repite la misma solicitud',async()=>{
    const models=[];
    await assert.rejects(askAi({apiKey:'k',model:FALLBACK_MODEL,messages:[],log:silent,fetcher:async(_u,init)=>{
        models.push(JSON.parse(init.body).model);return fail(500);
    }}),/no pudo responder/);
    assert.deepEqual(models,[FALLBACK_MODEL]);
});
test('OpenRouter: error dentro de un 200 y errores de red también se reintentan',async()=>{
    let n=0;
    assert.equal(await askAi({apiKey:'k',messages:[],log:silent,fetcher:async()=>{
        n++;if(n===1)return new Response(JSON.stringify({error:{code:502,message:'Provider returned error'}}),{status:200});
        return ok('ok');
    }}),'ok');
    n=0;
    assert.equal(await askAi({apiKey:'k',messages:[],log:silent,fetcher:async()=>{if(++n===1)throw new TypeError('fetch failed');return ok('ok2');}}),'ok2');
});
test('OpenRouter: sin reintento con clave inválida, saldo negativo o límite diario, y mensajes seguros',async()=>{
    const cases=[[401,'x',/no está disponible/],[402,'x',/no está disponible/],[403,'x',/no está disponible/],[429,'Rate limit exceeded: free-models-per-day',/límite diario/]];
    for(const [status,detail,message] of cases){
        let calls=0;const logs=[];
        await assert.rejects(askAi({apiKey:'sk-secret',messages:[{role:'user',content:'PRIVATE'}],log:m=>logs.push(m),fetcher:async()=>{calls++;return fail(status,detail);}}),e=>e instanceof UtilityError&&message.test(e.message)&&!/sk-secret|PRIVATE/.test(e.message));
        assert.equal(calls,1);
        assert.ok(logs.every(l=>!/sk-secret|PRIVATE/.test(l)));assert.match(logs[0],new RegExp('\\('+status+'\\)'));
    }
});
test('OpenRouter: dos fallos seguidos terminan en error amable; sin clave no hay solicitud',async()=>{
    let calls=0;
    await assert.rejects(askAi({apiKey:'k',messages:[],log:silent,fetcher:async()=>{calls++;return fail(500);}}),/no pudo responder/);
    assert.equal(calls,2);
    calls=0;
    await assert.rejects(askAi({apiKey:'k',messages:[],log:silent,fetcher:async()=>{calls++;return fail(429,'upstream');}}),/saturada/);
    await assert.rejects(askAi({apiKey:'',messages:[],fetcher:async()=>{throw Error('no debe llamar');}}),/no está configurada/);
});
test('OpenRouter: acepta contenido como lista de partes',async()=>{
    const r=new Response(JSON.stringify({choices:[{message:{content:[{type:'text',text:'a'},{type:'text',text:'b'}]}}]}),{status:200});
    assert.equal(await askAi({apiKey:'k',messages:[],log:silent,fetcher:async()=>r}),'ab');
});

function chat(){
    const sent=[];
    return {sent,sock:{sendMessage:async(jid,content,opts)=>{sent.push({jid,content,opts});}}};
}
const msg=(extra={})=>({key:{remoteJid:'584120000000@s.whatsapp.net',id:'1'},message:{conversation:'#ia hola',...extra}});

test('comando: sin clave responde y no toca la red; el bot sigue funcionando',async()=>{
    const {sock,sent}=chat();let asked=false;
    const cmd=createIaCommand({getConfig:()=>aiConfig({}),ask:async()=>{asked=true;}});
    assert.equal(await cmd(sock,msg(),['hola']),false);
    assert.equal(asked,false);assert.match(sent[0].content.text,/no está configurada/);
});
test('comando: uso sin texto, respuesta correcta, trozos largos y liberación del cupo',async()=>{
    const {sock,sent}=chat();
    const config=()=>aiConfig({OPENROUTER_API_KEY:'k',IA_COOLDOWN_SECONDS:'1'});
    const limiter=new AiLimiter({cooldownMs:0,maxActive:1});
    const cmd=createIaCommand({getConfig:config,limiter,ask:async({messages,apiKey,model})=>{
        assert.equal(apiKey,'k');assert.equal(model,DEFAULT_MODEL);assert.match(messages[1].content,/pregunta/);
        return '**Respuesta** '+'palabra '.repeat(1200);
    }});
    assert.equal(await cmd(sock,msg(),[]),false);assert.match(sent.at(-1).content.text,/Escribe tu pregunta/);
    sent.length=0;
    assert.equal(await cmd(sock,msg(),['una','pregunta']),undefined);
    assert.ok(sent.length>=2);assert.ok(sent.every(s=>s.content.text.length<=3500&&s.opts.quoted));
    assert.match(sent[0].content.text,/^\*Respuesta\*/);
    assert.equal(limiter.active,0);
});
test('comando: usa el mensaje citado y libera el cupo aunque la IA falle',async()=>{
    const {sock,sent}=chat();
    const limiter=new AiLimiter({cooldownMs:0,maxActive:1});
    let prompt;
    const cmd=createIaCommand({getConfig:()=>aiConfig({OPENROUTER_API_KEY:'k'}),limiter,ask:async({messages})=>{prompt=messages[1].content;throw new UtilityError('La IA está saturada.');}});
    const quoted=msg({conversation:undefined,extendedTextMessage:{text:'#ia',contextInfo:{quotedMessage:{conversation:'texto del otro'}}}});
    assert.equal(await cmd(sock,quoted,[]),false);
    assert.match(prompt,/texto del otro/);assert.equal(sent[0].content.text,'La IA está saturada.');
    assert.equal(limiter.active,0);
});
test('comando: errores inesperados no filtran detalles internos',async()=>{
    const {sock,sent}=chat();
    const cmd=createIaCommand({getConfig:()=>aiConfig({OPENROUTER_API_KEY:'sk-secret'}),ask:async()=>{throw new Error('boom sk-secret');}});
    assert.equal(await cmd(sock,msg(),['x']),false);
    assert.equal(sent[0].content.text,'La IA no está disponible en este momento.');
});
test('comando: el enfriamiento por usuario se aplica entre mensajes seguidos',async()=>{
    const {sock,sent}=chat();
    const cmd=createIaCommand({getConfig:()=>aiConfig({OPENROUTER_API_KEY:'k'}),ask:async()=>'ok'});
    assert.equal(await cmd(sock,msg(),['uno']),undefined);
    assert.equal(await cmd(sock,msg(),['dos']),false);
    assert.match(sent.at(-1).content.text,/Espera \d+ s/);
});

// ---------------------------------------------------------------------------------------------
// Imágenes (Gemini)
// ---------------------------------------------------------------------------------------------
const gok=text=>new Response(JSON.stringify({candidates:[{content:{parts:[{text}]},finishReason:'STOP'}]}),{status:200});
const gfail=(status,message='x')=>new Response(JSON.stringify({error:{code:status,message}}),{status});
const IMG={mimeType:'image/jpeg',data:'QUJD'};
const ask1=(over={})=>({apiKey:'AIza-test-key',system:'sys',text:'resuelve',image:IMG,log:silent,...over});

test('visión: config por defecto, modelo inválido y límites',()=>{
    assert.deepEqual(visionConfig({}),{apiKey:'',textModel:'gemini-3.5-flash-lite',model:DEFAULT_VISION_MODEL,maxTokens:DEFAULT_VISION_MAX_TOKENS});
    assert.equal(visionConfig({GEMINI_MODEL:' gemini-3.5-flash-lite '}).model,'gemini-3.5-flash-lite');
    for(const bad of ['bad model','x;rm','../x','','a'.repeat(61)])assert.equal(visionConfig({GEMINI_MODEL:bad}).model,DEFAULT_VISION_MODEL);
    const c=visionConfig({GEMINI_API_KEY:' g ',IA_VISION_MAX_TOKENS:'4000'});
    assert.equal(c.apiKey,'g');assert.equal(c.maxTokens,4000);
    assert.equal(visionConfig({IA_VISION_MAX_TOKENS:'99999'}).maxTokens,DEFAULT_VISION_MAX_TOKENS);
});
test('visión: prompt con y sin pregunta, con texto citado y validaciones',()=>{
    assert.match(buildVisionPrompt('').text,/Resuelve los ejercicios/);
    assert.equal(buildVisionPrompt('  explícame el 2  ').text,'explícame el 2');
    const quoted=buildVisionPrompt('hola','texto citado').text;
    assert.match(quoted,/texto citado/);assert.match(quoted,/hola$/);
    assert.match(buildVisionPrompt('x').system,/WhatsApp/);
    assert.throws(()=>buildVisionPrompt('a'.repeat(MAX_QUESTION_CHARS+1)),/demasiado larga/);
});
test('Gemini: clave solo en cabecera, endpoint fijo, imagen en base64 y devuelve el texto',async()=>{
    let seen;
    const text=await askGemini(ask1({model:'gemini-x',fetcher:async(url,init)=>{seen={url,init};return gok('respuesta');}}));
    assert.equal(text,'respuesta');
    assert.equal(seen.url,geminiUrl('gemini-x'));assert.ok(seen.url.startsWith(GEMINI_API_BASE));
    assert.ok(!seen.url.includes('AIza-test-key'));
    assert.equal(seen.init.redirect,'error');assert.equal(seen.init.headers['x-goog-api-key'],'AIza-test-key');
    assert.ok(!('Authorization' in seen.init.headers));
    const body=JSON.parse(seen.init.body);
    assert.equal(body.systemInstruction.parts[0].text,'sys');
    assert.deepEqual(body.contents[0].parts,[{inlineData:{mimeType:'image/jpeg',data:'QUJD'}},{text:'resuelve'}]);
    assert.equal(body.generationConfig.maxOutputTokens,DEFAULT_VISION_MAX_TOKENS);
});
test('Gemini: ignora las partes de razonamiento y une el resto',async()=>{
    const r=new Response(JSON.stringify({candidates:[{content:{parts:[{text:'pienso',thought:true},{text:'a'},{text:'b'}]}}]}),{status:200});
    assert.equal(await askGemini(ask1({fetcher:async()=>r})),'ab');
});
test('Gemini: reintenta con el modelo de respaldo si falla por algo transitorio',async()=>{
    const firsts=[()=>gfail(404),()=>gfail(503),()=>gfail(429,'Quota exceeded: GenerateRequestsPerDayPerProjectPerModel-FreeTier'),()=>gfail(429,'rate'),()=>gok('  '),()=>new Response('no json',{status:200}),()=>new Response(JSON.stringify({error:{code:500,message:'boom'}}),{status:200})];
    for(const first of firsts){
        const models=[];
        const text=await askGemini(ask1({model:'old-model',fetcher:async url=>{
            models.push(decodeURIComponent(url.slice(GEMINI_API_BASE.length).split(':')[0]));
            return models.length===1?first():gok('bien');
        }}));
        assert.equal(text,'bien');assert.deepEqual(models,['old-model',FALLBACK_VISION_MODEL]);
    }
});
test('Gemini: errores de red también se reintentan; si el modelo ya es el de respaldo no se repite',async()=>{
    let n=0;
    assert.equal(await askGemini(ask1({fetcher:async()=>{if(++n===1)throw new TypeError('fetch failed');return gok('ok');}})),'ok');
    const models=[];
    await assert.rejects(askGemini(ask1({model:FALLBACK_VISION_MODEL,fetcher:async url=>{models.push(url);return gfail(500);}})),/no pudo analizar/);
    assert.equal(models.length,1);
});
test('Gemini: sin reintento con clave inválida, permiso denegado o imagen rechazada, y mensajes seguros',async()=>{
    const cases=[
        [400,'API key not valid. Please pass a valid API key.',/no está disponible/],
        [401,'x',/no está disponible/],
        [403,'Key AIzaSyA1234567890123456789012345 blocked',/no está disponible/],
        [400,'Unable to process input image',/No pude analizar/]
    ];
    for(const [status,detail,message] of cases){
        let calls=0;const logs=[];
        await assert.rejects(askGemini(ask1({apiKey:'AIzaSyA1234567890123456789012345',text:'PRIVATE',log:l=>logs.push(l),fetcher:async()=>{calls++;return gfail(status,detail);}})),
            e=>e instanceof UtilityError&&message.test(e.message)&&!/AIza|PRIVATE/.test(e.message));
        assert.equal(calls,1);
        assert.ok(logs.every(l=>!/AIza|PRIVATE|QUJD/.test(l)));assert.match(logs.at(-1),new RegExp('\\('+status+'\\)'));
    }
    let calls=0;
    await assert.rejects(askGemini(ask1({fetcher:async()=>{calls++;return new Response(JSON.stringify({promptFeedback:{blockReason:'SAFETY'}}),{status:200});}})),/No pude analizar/);
    assert.equal(calls,1);
});
test('Gemini: dos cuotas agotadas terminan en error amable; sin clave o sin imagen no hay solicitud',async()=>{
    let calls=0;
    await assert.rejects(askGemini(ask1({fetcher:async()=>{calls++;return gfail(429,'Quota exceeded for GenerateRequestsPerDayPerProjectPerModel-FreeTier');}})),/límite diario/);
    assert.equal(calls,2);
    await assert.rejects(askGemini(ask1({fetcher:async()=>gfail(429,'too many requests')})),/saturada/);
    await assert.rejects(askGemini(ask1({apiKey:'',fetcher:async()=>{throw Error('no debe llamar');}})),/no está configurado/);
    await assert.rejects(askGemini(ask1({image:undefined,fetcher:async()=>{throw Error('no debe llamar');}})),/No se pudo leer la imagen/);
});

const imageMsg=(extra={})=>({key:{remoteJid:'584120000000@s.whatsapp.net',id:'2'},message:{imageMessage:{mimetype:'image/jpeg',caption:'#ia resuelve',fileLength:1000,...extra}}});
test('imagen: se detecta directa, citada y como documento; texto, stickers y otros formatos no cuentan',()=>{
    assert.equal(findImageTarget(imageMsg()).mimeType,'image/jpeg');
    assert.equal(findImageTarget(imageMsg({mimetype:'image/png; charset=x'})).mimeType,'image/png');
    const quoted={key:{remoteJid:'a@s.whatsapp.net',id:'3'},message:{extendedTextMessage:{text:'#ia',contextInfo:{quotedMessage:{imageMessage:{mimetype:'image/webp'}}}}}};
    assert.equal(findImageTarget(quoted).mimeType,'image/webp');
    const doc={key:{remoteJid:'a@s.whatsapp.net',id:'4'},message:{documentMessage:{mimetype:'image/jpeg',caption:'#ia'}}};
    assert.equal(findImageTarget(doc).mimeType,'image/jpeg');
    assert.equal(findImageTarget(msg()),null);
    const quotedText={key:{remoteJid:'a@s.whatsapp.net',id:'5'},message:{extendedTextMessage:{text:'#ia',contextInfo:{quotedMessage:{conversation:'hola'}}}}};
    assert.equal(findImageTarget(quotedText),null);
    const sticker={key:{remoteJid:'a@s.whatsapp.net',id:'6'},message:{extendedTextMessage:{text:'#ia',contextInfo:{quotedMessage:{stickerMessage:{mimetype:'image/webp'}}}}}};
    assert.equal(findImageTarget(sticker),null);
    assert.throws(()=>findImageTarget(imageMsg({mimetype:'image/gif'})),/Formato de imagen no compatible/);
});
test('comando: con imagen usa Gemini (no OpenRouter), pasa la pregunta y libera el cupo',async()=>{
    const {sock,sent}=chat();
    const limiter=new AiLimiter({cooldownMs:0,maxActive:1});
    let seen,loaded;
    const cmd=createIaCommand({
        getConfig:()=>aiConfig({OPENROUTER_API_KEY:'or'}),getVisionConfig:()=>visionConfig({GEMINI_API_KEY:'g'}),limiter,
        ask:async()=>{throw new Error('OpenRouter no debe usarse con imágenes');},
        findImage:()=>({target:{},mimeType:'image/jpeg'}),
        loadImage:async f=>{loaded=f;return IMG;},
        askVision:async o=>{seen=o;return '**Resultado:** x = 2';}
    });
    assert.equal(await cmd(sock,imageMsg(),['resuelve','el','2']),undefined);
    assert.equal(loaded.mimeType,'image/jpeg');
    assert.equal(seen.apiKey,'g');assert.equal(seen.model,DEFAULT_VISION_MODEL);assert.equal(seen.maxTokens,DEFAULT_VISION_MAX_TOKENS);
    assert.equal(seen.text,'resuelve el 2');assert.deepEqual(seen.image,IMG);assert.match(seen.system,/WhatsApp/);
    assert.equal(sent[0].content.text,'*Resultado:* x = 2');assert.ok(sent[0].opts.quoted);
    assert.equal(limiter.active,0);
});
test('comando: con imagen y sin GEMINI_API_KEY avisa sin descargar ni gastar cupo; con texto sigue funcionando',async()=>{
    const {sock,sent}=chat();
    const limiter=new AiLimiter({cooldownMs:0,maxActive:1});
    let downloaded=false;
    const cmd=createIaCommand({
        getConfig:()=>aiConfig({OPENROUTER_API_KEY:'or'}),getVisionConfig:()=>visionConfig({}),limiter,ask:async()=>'texto ok',
        findImage:m=>m.key.id==='2'?{target:{},mimeType:'image/jpeg'}:null,
        loadImage:async()=>{downloaded=true;return IMG;}
    });
    assert.equal(await cmd(sock,imageMsg(),[]),false);
    assert.match(sent[0].content.text,/análisis de imágenes no está configurado/);
    assert.equal(downloaded,false);assert.equal(limiter.active,0);assert.equal(limiter.count,0);
    assert.equal(await cmd(sock,msg(),['hola']),undefined);
    assert.equal(sent.at(-1).content.text,'texto ok');
});
test('comando: errores de descarga o de Gemini liberan el cupo y no filtran detalles',async()=>{
    const {sock,sent}=chat();
    const limiter=new AiLimiter({cooldownMs:0,maxActive:1});
    let mode='download';
    const cmd=createIaCommand({
        getConfig:()=>aiConfig({OPENROUTER_API_KEY:'or'}),getVisionConfig:()=>visionConfig({GEMINI_API_KEY:'sk-secret'}),limiter,
        findImage:()=>({target:{},mimeType:'image/jpeg'}),
        loadImage:async()=>{if(mode==='download')throw new UtilityError('La imagen es demasiado grande (máximo 8 MB).');return IMG;},
        askVision:async()=>{throw new Error('boom sk-secret');}
    });
    assert.equal(await cmd(sock,imageMsg(),[]),false);
    assert.match(sent.at(-1).content.text,/demasiado grande/);assert.equal(limiter.active,0);
    mode='ask';
    assert.equal(await cmd(sock,imageMsg(),[]),false);
    assert.equal(sent.at(-1).content.text,'La IA no está disponible en este momento.');assert.equal(limiter.active,0);
});

// Texto: Gemini principal, OpenRouter de respaldo
const msgs=[{role:'system',content:'S'},{role:'user',content:'U'}];
const keys={gemini:{apiKey:'g'},config:{apiKey:'o',model:'m',maxTokens:100},messages:msgs};

test('Texto: Gemini responde sin imagen y no se llama a OpenRouter',async()=>{
    let body,url;
    const text=await createTextAsk({ask:async()=>assert.fail('no debía usarse'),
        askModel:o=>askGemini({...o,fetcher:async(u,init)=>{url=u;body=JSON.parse(init.body);return gok('hola');}})})(keys);
    assert.equal(text,'hola');assert.equal(url,geminiUrl('gemini-3.5-flash-lite'));
    assert.deepEqual(body.contents[0].parts,[{text:'U'}]);
});

test('Texto: si Gemini falla se usa OpenRouter, sin gastar el cupo de Flash',async()=>{
    let calls=0;
    const text=await createTextAsk({ask:async()=>'respaldo',
        askModel:o=>askGemini({...o,log:()=>{},fetcher:async()=>{calls++;return gfail(429,'Quota PerDay');}})})(keys);
    assert.equal(text,'respaldo');assert.equal(calls,1);
});

test('Texto: un bloqueo de seguridad no se reenvía y sin clave de Gemini va directo a OpenRouter',async()=>{
    const blocked=createTextAsk({ask:async()=>assert.fail('no debía usarse'),
        askModel:o=>askGemini({...o,log:()=>{},fetcher:async()=>new Response(JSON.stringify({promptFeedback:{blockReason:'SAFETY'}}),{status:200})})});
    await assert.rejects(blocked(keys),/No puedo responder/);
    assert.equal(await createTextAsk({ask:async()=>'or',askModel:async()=>assert.fail('sin clave')})({...keys,gemini:{apiKey:''}}),'or');
});
