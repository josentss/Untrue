import {UtilityError} from '../core/utilityPolicy.js';
import {DEFAULT_IMAGE_MODEL,DEFAULT_IMAGE_INPUT_PX,IMAGE_MODEL_RE,IMAGE_OUTPUT_PX,outputSize} from '../core/imagePolicy.js';
import {readBounded} from './socialHttp.js';

// Endpoint fijo de Cloudflare: el token solo viaja en la cabecera Authorization y no se siguen redirecciones.
export const CF_API_BASE='https://api.cloudflare.com/client/v4/accounts/';
export const imageUrl=(accountId,model)=>CF_API_BASE+accountId+'/ai/run/'+model;
const ACCOUNT_RE=/^[0-9a-f]{32}$/i;

const isTimeout=e=>e?.name==='TimeoutError'||e?.name==='AbortError';
const keyRejected=f=>[401,403].includes(f?.status)||f?.code===10000;
// Al agotar los 10.000 Neurons gratuitos Cloudflare responde con un mensaje que lo indica (plan gratuito: no cobra, solo bloquea).
const dailyLimit=f=>/daily free allocation|neurons/i.test(f?.detail||'')||f?.code===4006;
const badRequest=f=>[400,422].includes(f?.status);

// Reduce la foto al tamaño que admite FLUX.2 (lado mayor <= inputPx), respeta la orientación EXIF y la pasa a PNG.
// sharp ya es dependencia del bot; se importa solo cuando hace falta una edición.
export async function prepareInput(buffer,inputPx=DEFAULT_IMAGE_INPUT_PX){
    const sharp=(await import('sharp')).default;
    const {data,info}=await sharp(buffer,{limitInputPixels:50_000_000,failOn:'error'})
        .rotate()
        .resize({width:inputPx,height:inputPx,fit:'inside',withoutEnlargement:true})
        .png()
        .toBuffer({resolveWithObject:true});
    return {data,width:info.width,height:info.height};
}

// Cloudflare devuelve la imagen en base64; se comprueba por su cabecera que de verdad sea una imagen.
function sniff(buf){
    if(buf.length>8&&buf[0]===0x89&&buf[1]===0x50&&buf[2]===0x4e&&buf[3]===0x47)return 'image/png';
    if(buf.length>3&&buf[0]===0xff&&buf[1]===0xd8&&buf[2]===0xff)return 'image/jpeg';
    if(buf.length>12&&buf.toString('latin1',0,4)==='RIFF'&&buf.toString('latin1',8,12)==='WEBP')return 'image/webp';
    return null;
}

async function request({accountId,apiToken,model,prompt,input,size,timeout,fetcher}){
    // FLUX.2 en Workers AI usa multipart/form-data incluso para texto solo. No se fija Content-Type: fetch añade el boundary.
    const form=new FormData();
    form.append('prompt',prompt);
    form.append('width',String(size.width));
    form.append('height',String(size.height));
    if(input)form.append('input_image_0',new Blob([input],{type:'image/png'}),'input.png');
    let res;
    try{
        res=await fetcher(imageUrl(accountId,model),{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(timeout),
            headers:{Authorization:'Bearer '+apiToken},
            body:form
        });
    }catch(e){return {status:isTimeout(e)?'timeout':'network'};}
    try{
        if(!res.ok){
            let detail='',code;
            try{const e=JSON.parse(await readBounded(res,65536))?.errors?.[0];detail=String(e?.message||'');code=e?.code;}catch{}
            return {status:res.status,detail,code};
        }
        const data=JSON.parse(await readBounded(res,24*1024*1024));
        if(data?.success===false){
            const e=data?.errors?.[0];
            return {status:'upstream',detail:String(e?.message||''),code:e?.code};
        }
        const b64=data?.result?.image;
        if(typeof b64!=='string'||!b64)return {status:'empty'};
        const image=Buffer.from(b64,'base64');
        const mimeType=sniff(image);
        return mimeType?{image,mimeType}:{status:'invalid'};
    }catch(e){return {status:isTimeout(e)?'timeout':'invalid'};}
}

const HINTS={
    401:'token rechazado: revisar CLOUDFLARE_API_TOKEN (permiso Workers AI) y CLOUDFLARE_ACCOUNT_ID en Railway',
    403:'token sin permiso: revisar que incluya Workers AI y CLOUDFLARE_ACCOUNT_ID en Railway',
    404:'modelo o cuenta no encontrados: revisar CF_IMAGE_MODEL y CLOUDFLARE_ACCOUNT_ID'
};
function failure(f,log){
    // Nunca se registran prompts, imágenes ni el token.
    const reason=String(f.detail||'').replace(/\s+/g,' ').slice(0,200);
    const hint=keyRejected(f)?HINTS[401]:HINTS[f.status];
    log('IA imágenes: Cloudflare no respondió ('+f.status+(f.code?'/'+f.code:'')+')'+(hint?': '+hint:'')+(reason?' | motivo: '+reason:''));
    if(keyRejected(f))return new UtilityError('La generación de imágenes no está disponible en este momento.');
    if(dailyLimit(f))return new UtilityError('Se agotó el límite diario gratuito de imágenes. Se renueva a las 00:00 UTC; intenta más tarde.');
    if(f.status===429)return new UtilityError('La IA de imágenes está saturada en este momento. Intenta de nuevo en un minuto.');
    if(badRequest(f))return new UtilityError('No pude generar esa imagen. Prueba con otra descripción o con otra foto.');
    return new UtilityError('No se pudo generar la imagen. Intenta de nuevo.');
}

/**
 * Genera una imagen desde texto o, si se pasa `image` (Buffer), la edita siguiendo la instrucción del prompt.
 * Un solo intento: cada solicitud gasta Neurons del cupo diario gratuito y reintentar los agotaría más rápido.
 * Devuelve {image:Buffer,mimeType}.
 */
export async function generateImage({accountId,apiToken,model=DEFAULT_IMAGE_MODEL,prompt,image,inputPx=DEFAULT_IMAGE_INPUT_PX,fetcher=fetch,prepare=prepareInput,totalTimeout=60000,log=console.warn}={}){
    if(!accountId||!apiToken)throw new UtilityError('La generación de imágenes no está configurada en este bot.');
    if(!ACCOUNT_RE.test(accountId)||!IMAGE_MODEL_RE.test(model))throw new UtilityError('La generación de imágenes no está bien configurada.');
    if(!prompt)throw new UtilityError('Falta la descripción de la imagen.');
    let input,size={width:IMAGE_OUTPUT_PX,height:IMAGE_OUTPUT_PX};
    if(image){
        try{
            const prepared=await prepare(image,inputPx);
            input=prepared.data;size=outputSize(prepared.width,prepared.height);
        }catch{throw new UtilityError('No pude leer esa imagen. Prueba con otra en JPG o PNG.');}
    }
    const result=await request({accountId,apiToken,model,prompt,input,size,timeout:totalTimeout,fetcher});
    if(result.image)return result;
    throw failure(result,log);
}
