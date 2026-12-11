import test from 'node:test';
import assert from 'node:assert/strict';
import {AiLimiter,aiConfig,buildMessages,cleanAnswer,DEFAULT_MODEL,DEFAULT_MAX_TOKENS,FALLBACK_MODEL,MAX_QUESTION_CHARS} from '../core/aiPolicy.js';
import {askAi,OPENROUTER_URL} from '../services/openrouter.js';
import {createIaCommand} from '../commands/ia.js';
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
