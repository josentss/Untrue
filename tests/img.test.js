import test from 'node:test';
import assert from 'node:assert/strict';
import {AiLimiter} from '../core/aiPolicy.js';
import {imageConfig,buildImagePrompt,outputSize,DEFAULT_IMAGE_MODEL,DEFAULT_IMAGE_INPUT_PX,MAX_IMAGE_PROMPT_CHARS} from '../core/imagePolicy.js';
import {generateImage,prepareInput,imageUrl,CF_API_BASE} from '../services/cloudflareImage.js';
import {createImgCommand} from '../commands/img.js';
import {UtilityError} from '../core/utilityPolicy.js';

const ACC='0123456789abcdef0123456789abcdef';
const TOKEN='cf-secret-token';
const silent=()=>{};
const PNG_B64=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0]).toString('base64');
const okImage=(b64=PNG_B64)=>new Response(JSON.stringify({success:true,errors:[],messages:[],result:{image:b64}}),{status:200});
const cfFail=(status,message='x',code)=>new Response(JSON.stringify({success:false,errors:[{code,message}]}),{status});
const base=(over={})=>({accountId:ACC,apiToken:TOKEN,prompt:'un gato',log:silent,...over});

test('imagen: config por defecto, modelo inválido y límites',()=>{
    assert.deepEqual(imageConfig({}),{accountId:'',apiToken:'',model:DEFAULT_IMAGE_MODEL,inputPx:DEFAULT_IMAGE_INPUT_PX,cooldownMs:20000,dailyLimit:20});
    const c=imageConfig({CLOUDFLARE_ACCOUNT_ID:' '+ACC+' ',CLOUDFLARE_API_TOKEN:' t ',CF_IMAGE_MODEL:' @cf/black-forest-labs/flux-2-klein-9b ',CF_IMAGE_INPUT_PX:'768',IMG_COOLDOWN_SECONDS:'30',IMG_DAILY_LIMIT:'8'});
    assert.equal(c.accountId,ACC);assert.equal(c.apiToken,'t');assert.equal(c.model,'@cf/black-forest-labs/flux-2-klein-9b');
    assert.equal(c.inputPx,768);assert.equal(c.cooldownMs,30000);assert.equal(c.dailyLimit,8);
    // Solo FLUX.2 (formato multipart); cualquier otra cosa vuelve al modelo por defecto.
    for(const bad of ['@cf/black-forest-labs/flux-1-schnell','flux-2-klein-4b','x;rm -rf','../x','','@cf/black-forest-labs/flux-2-'+'a'.repeat(40)])assert.equal(imageConfig({CF_IMAGE_MODEL:bad}).model,DEFAULT_IMAGE_MODEL);
    assert.equal(imageConfig({CF_IMAGE_INPUT_PX:'99999'}).inputPx,DEFAULT_IMAGE_INPUT_PX);
    assert.equal(imageConfig({IMG_DAILY_LIMIT:'0'}).dailyLimit,20);
});
test('imagen: texto de la descripción, texto citado y validaciones',()=>{
    assert.equal(buildImagePrompt('  un gato  '),'un gato');
    assert.equal(buildImagePrompt('',{context:'descripción citada'}),'descripción citada');
    assert.throws(()=>buildImagePrompt(''),/Describe la imagen/);
    // Al editar, el texto citado no sustituye a la instrucción.
    assert.throws(()=>buildImagePrompt('',{editing:true,context:'otro'}),/qué quieres cambiar/);
    assert.equal(buildImagePrompt('cambia el texto',{editing:true}),'cambia el texto');
    assert.throws(()=>buildImagePrompt('a'.repeat(MAX_IMAGE_PROMPT_CHARS+1)),/demasiado larga/);
});
test('imagen: tamaño de salida conserva la proporción en múltiplos de 16',()=>{
    assert.deepEqual(outputSize(512,512),{width:1024,height:1024});
    assert.deepEqual(outputSize(512,256),{width:1024,height:512});
    assert.deepEqual(outputSize(300,400),{width:768,height:1024});
    assert.deepEqual(outputSize(100,1000),{width:256,height:1024});
    const {width,height}=outputSize(333,517);
    assert.ok(width%16===0&&height%16===0&&Math.max(width,height)<=1024);
});
test('limitador: el aviso usa el nombre del comando indicado',()=>{
    let t=0;
    const l=new AiLimiter({cooldownMs:10000,dailyLimit:1,now:()=>t,label:'#img'});
    l.acquire('a')();
    assert.throws(()=>l.acquire('a'),/Espera 10 s antes de volver a usar #img\./);
    t+=11000;
    assert.throws(()=>l.acquire('b'),/límite diario de #img/);
});

test('Cloudflare: texto a imagen en multipart, token solo en cabecera y devuelve la imagen',async()=>{
    let seen;
    const r=await generateImage(base({fetcher:async(url,init)=>{seen={url,init};return okImage();}}));
    assert.equal(r.mimeType,'image/png');assert.ok(Buffer.isBuffer(r.image));
    assert.equal(seen.url,imageUrl(ACC,DEFAULT_IMAGE_MODEL));assert.ok(seen.url.startsWith(CF_API_BASE));
    assert.ok(!seen.url.includes(TOKEN));
    assert.equal(seen.init.method,'POST');assert.equal(seen.init.redirect,'error');
    assert.equal(seen.init.headers.Authorization,'Bearer '+TOKEN);
    assert.ok(!('Content-Type' in seen.init.headers));
    const form=seen.init.body;
    assert.ok(form instanceof FormData);
    assert.equal(form.get('prompt'),'un gato');assert.equal(form.get('width'),'1024');assert.equal(form.get('height'),'1024');
    assert.equal(form.get('input_image_0'),null);
});
test('Cloudflare: edición envía la foto reducida como input_image_0 y mantiene su proporción',async()=>{
    let seen,prepared;
    const prepare=async(buf,px)=>{prepared={buf,px};return {data:Buffer.from('PNGDATA'),width:300,height:400};};
    await generateImage(base({image:Buffer.from('FOTO'),inputPx:768,prepare,prompt:'cambia el texto',fetcher:async(url,init)=>{seen=init;return okImage();}}));
    assert.equal(prepared.buf.toString(),'FOTO');assert.equal(prepared.px,768);
    const form=seen.body;
    assert.equal(form.get('prompt'),'cambia el texto');assert.equal(form.get('width'),'768');assert.equal(form.get('height'),'1024');
    const file=form.get('input_image_0');
    assert.ok(file instanceof Blob);assert.equal(await file.text(),'PNGDATA');
});
test('Cloudflare: reconoce JPEG y WebP y rechaza respuestas que no son imágenes',async()=>{
    const jpeg=Buffer.from([0xff,0xd8,0xff,0xe0,0,0]).toString('base64');
    assert.equal((await generateImage(base({fetcher:async()=>okImage(jpeg)}))).mimeType,'image/jpeg');
    const webp=Buffer.concat([Buffer.from('RIFF'),Buffer.from([0,0,0,0]),Buffer.from('WEBPVP8 ')]).toString('base64');
    assert.equal((await generateImage(base({fetcher:async()=>okImage(webp)}))).mimeType,'image/webp');
    for(const body of [okImage(Buffer.from('esto no es una imagen').toString('base64')),okImage(''),new Response(JSON.stringify({success:true,result:{}}),{status:200}),new Response('no json',{status:200})]){
        await assert.rejects(generateImage(base({fetcher:async()=>body})),/No se pudo generar/);
    }
});
test('Cloudflare: errores amables, un solo intento y logs sin token ni prompt',async()=>{
    const cases=[
        [401,'Authentication error',10000,/no está disponible/],
        [403,'forbidden',undefined,/no está disponible/],
        [429,'you have used up your daily free allocation of 10,000 neurons',4006,/límite diario/],
        [429,'capacity temporarily exceeded',3040,/saturada/],
        [400,'input flagged',undefined,/No pude generar esa imagen/],
        [500,'boom',undefined,/No se pudo generar/]
    ];
    for(const [status,detail,code,message] of cases){
        let calls=0;const logs=[];
        await assert.rejects(generateImage(base({apiToken:TOKEN,prompt:'PRIVATE',log:l=>logs.push(l),fetcher:async()=>{calls++;return cfFail(status,detail,code);}})),
            e=>e instanceof UtilityError&&message.test(e.message)&&!new RegExp(TOKEN+'|PRIVATE').test(e.message));
        assert.equal(calls,1);
        assert.ok(logs.every(l=>!new RegExp(TOKEN+'|PRIVATE').test(l)));
        assert.match(logs[0],new RegExp('\\('+status));
    }
    let calls=0;
    await assert.rejects(generateImage(base({fetcher:async()=>{calls++;throw new TypeError('fetch failed');}})),/No se pudo generar/);
    assert.equal(calls,1);
    const timeout=Object.assign(new Error('t'),{name:'TimeoutError'});
    await assert.rejects(generateImage(base({fetcher:async()=>{throw timeout;}})),/No se pudo generar/);
});
test('Cloudflare: sin credenciales, con cuenta o modelo inválidos, sin texto o con foto ilegible no hay solicitud',async()=>{
    const boom=async()=>{throw Error('no debe llamar');};
    await assert.rejects(generateImage(base({apiToken:'',fetcher:boom})),/no está configurada/);
    await assert.rejects(generateImage(base({accountId:'',fetcher:boom})),/no está configurada/);
    await assert.rejects(generateImage(base({accountId:'../../x',fetcher:boom})),/no está bien configurada/);
    await assert.rejects(generateImage(base({model:'@cf/meta/llama',fetcher:boom})),/no está bien configurada/);
    await assert.rejects(generateImage(base({prompt:'',fetcher:boom})),/Falta la descripción/);
    await assert.rejects(generateImage(base({image:Buffer.from('x'),prepare:async()=>{throw new Error('heic');},fetcher:boom})),/No pude leer esa imagen/);
});

let sharp=null;
try{sharp=(await import('sharp')).default;}catch{}
test('prepareInput: reduce la foto a PNG con el lado mayor limitado y no agranda las pequeñas',{skip:!sharp&&'sharp no está instalado en este entorno'},async()=>{
    const big=await sharp({create:{width:1000,height:500,channels:3,background:'#ffffff'}}).png().toBuffer();
    const r=await prepareInput(big,512);
    assert.equal(r.width,512);assert.equal(r.height,256);
    const meta=await sharp(r.data).metadata();
    assert.equal(meta.format,'png');assert.equal(meta.width,512);
    const small=await sharp({create:{width:100,height:80,channels:3,background:'#ffffff'}}).jpeg().toBuffer();
    const s=await prepareInput(small,512);
    assert.equal(s.width,100);assert.equal(s.height,80);
    await assert.rejects(prepareInput(Buffer.from('no es una imagen'),512));
});

function chat(){
    const sent=[];
    return {sent,sock:{sendMessage:async(jid,content,opts)=>{sent.push({jid,content,opts});}}};
}
const msg=(extra={})=>({key:{remoteJid:'584120000000@s.whatsapp.net',id:'1'},message:{conversation:'#img hola',...extra}});
const config=(over={})=>()=>({accountId:ACC,apiToken:TOKEN,model:DEFAULT_IMAGE_MODEL,inputPx:512,cooldownMs:0,dailyLimit:0,...over});
const IMG_RESULT={image:Buffer.from('IMAGEN'),mimeType:'image/png'};

test('comando #img: genera una imagen desde texto y la responde citando el mensaje',async()=>{
    const {sock,sent}=chat();
    const limiter=new AiLimiter({cooldownMs:0,maxActive:1,label:'#img'});
    let seen;
    const cmd=createImgCommand({getConfig:config(),limiter,findImage:()=>null,generate:async o=>{seen=o;return IMG_RESULT;}});
    assert.equal(await cmd(sock,msg(),['un','gato','astronauta']),undefined);
    assert.equal(seen.prompt,'un gato astronauta');assert.equal(seen.image,undefined);
    assert.equal(seen.accountId,ACC);assert.equal(seen.apiToken,TOKEN);assert.equal(seen.model,DEFAULT_IMAGE_MODEL);assert.equal(seen.inputPx,512);
    assert.equal(sent.length,1);
    assert.equal(sent[0].content.image.toString(),'IMAGEN');assert.equal(sent[0].content.mimetype,'image/png');assert.ok(sent[0].opts.quoted);
    assert.equal(limiter.active,0);
});
test('comando #img: con una foto la edita con la instrucción dada',async()=>{
    const {sock,sent}=chat();
    let seen,loaded;
    const cmd=createImgCommand({getConfig:config(),limiter:new AiLimiter({cooldownMs:0,maxActive:1}),
        findImage:()=>({target:{},mimeType:'image/jpeg'}),
        loadImage:async f=>{loaded=f;return {mimeType:'image/jpeg',data:'QUJD'};},
        generate:async o=>{seen=o;return IMG_RESULT;}});
    assert.equal(await cmd(sock,msg(),['cambia','el','texto']),undefined);
    assert.equal(loaded.mimeType,'image/jpeg');
    assert.equal(seen.prompt,'cambia el texto');assert.equal(seen.image.toString(),'ABC');
    assert.ok(sent[0].content.image);
});
test('comando #img: foto sin instrucción o sin descripción responde con ayuda sin descargar ni gastar cupo',async()=>{
    const {sock,sent}=chat();
    const limiter=new AiLimiter({cooldownMs:0,maxActive:1});
    let downloaded=false,generated=false;
    const cmd=createImgCommand({getConfig:config(),limiter,
        findImage:m=>m.key.id==='2'?{target:{},mimeType:'image/jpeg'}:null,
        loadImage:async()=>{downloaded=true;return {data:'QUJD'};},
        generate:async()=>{generated=true;return IMG_RESULT;}});
    assert.equal(await cmd(sock,{...msg(),key:{remoteJid:'584120000000@s.whatsapp.net',id:'2'}},[]),false);
    assert.match(sent.at(-1).content.text,/qué quieres cambiar/);
    assert.equal(await cmd(sock,msg(),[]),false);
    assert.match(sent.at(-1).content.text,/Describe la imagen/);
    assert.equal(downloaded,false);assert.equal(generated,false);assert.equal(limiter.count,0);assert.equal(limiter.active,0);
});
test('comando #img: responder a un texto con #img usa ese texto como descripción',async()=>{
    const {sock}=chat();
    let seen;
    const cmd=createImgCommand({getConfig:config(),limiter:new AiLimiter({cooldownMs:0,maxActive:1}),findImage:()=>null,generate:async o=>{seen=o;return IMG_RESULT;}});
    const quoted=msg({conversation:undefined,extendedTextMessage:{text:'#img',contextInfo:{quotedMessage:{conversation:'un faro bajo la lluvia'}}}});
    assert.equal(await cmd(sock,quoted,[]),undefined);
    assert.equal(seen.prompt,'un faro bajo la lluvia');
});
test('comando #img: sin credenciales avisa y no toca la red; el bot sigue funcionando',async()=>{
    const {sock,sent}=chat();
    let generated=false;
    const cmd=createImgCommand({getConfig:config({accountId:'',apiToken:''}),findImage:()=>null,generate:async()=>{generated=true;return IMG_RESULT;}});
    assert.equal(await cmd(sock,msg(),['gato']),false);
    assert.equal(generated,false);assert.match(sent[0].content.text,/no está configurada/);
});
test('comando #img: errores de descarga o del servicio liberan el cupo y no filtran detalles',async()=>{
    const {sock,sent}=chat();
    const limiter=new AiLimiter({cooldownMs:0,maxActive:1});
    let mode='download';
    const cmd=createImgCommand({getConfig:config(),limiter,
        findImage:()=>({target:{},mimeType:'image/jpeg'}),
        loadImage:async()=>{if(mode==='download')throw new UtilityError('La imagen es demasiado grande (máximo 8 MB).');return {data:'QUJD'};},
        generate:async()=>{if(mode==='known')throw new UtilityError('Se agotó el límite diario gratuito de imágenes.');throw new Error('boom '+TOKEN);}});
    assert.equal(await cmd(sock,msg(),['cambia']),false);
    assert.match(sent.at(-1).content.text,/demasiado grande/);assert.equal(limiter.active,0);
    mode='known';
    assert.equal(await cmd(sock,msg(),['cambia']),false);
    assert.match(sent.at(-1).content.text,/límite diario/);assert.equal(limiter.active,0);
    mode='unexpected';
    assert.equal(await cmd(sock,msg(),['cambia']),false);
    assert.equal(sent.at(-1).content.text,'La generación de imágenes no está disponible en este momento.');
    assert.ok(!sent.some(s=>String(s.content.text||'').includes(TOKEN)));
    assert.equal(limiter.active,0);
});
test('comando #img: el enfriamiento y el límite diario nombran #img',async()=>{
    const {sock,sent}=chat();
    const cmd=createImgCommand({getConfig:config({cooldownMs:20000,dailyLimit:5}),findImage:()=>null,generate:async()=>IMG_RESULT});
    assert.equal(await cmd(sock,msg(),['uno']),undefined);
    assert.equal(await cmd(sock,msg(),['dos']),false);
    assert.match(sent.at(-1).content.text,/Espera \d+ s antes de volver a usar #img/);
});
