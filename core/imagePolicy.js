import {positiveInt} from './config.js';
import {UtilityError,cleanText} from './utilityPolicy.js';

// FLUX.2 klein 4B en Cloudflare Workers AI: genera y edita imágenes con el mismo modelo.
// Capa gratuita de Cloudflare: 10.000 Neurons/día (unas 20-28 imágenes/día con este modelo; cada edición cuesta algo más).
// Solo se aceptan modelos FLUX.2 porque comparten el formato multipart (prompt + input_image_N).
export const DEFAULT_IMAGE_MODEL='@cf/black-forest-labs/flux-2-klein-4b';
export const IMAGE_MODEL_RE=/^@cf\/black-forest-labs\/flux-2-[a-z0-9-]{1,30}$/;
// Cloudflare documenta hasta 4 imágenes de entrada de 512x512 en FLUX.2. Se puede subir con CF_IMAGE_INPUT_PX
// (máx. 1024) si Cloudflare acepta entradas mayores y las ediciones salen borrosas.
export const DEFAULT_IMAGE_INPUT_PX=512;
export const IMAGE_OUTPUT_PX=1024;
export const MAX_IMAGE_PROMPT_CHARS=1000;
export const IMG_USAGE='Describe la imagen que quieres: #img un gato astronauta en la luna\nPara editar una foto, envíala con #img y la instrucción (o responde a la foto con #img): #img cambia el texto del cartel por "OFERTA"';
export const IMG_EDIT_USAGE='Escribe qué quieres cambiar en la foto: #img cambia el texto del cartel por "OFERTA"';

export function imageConfig(env=process.env){
    const requested=String(env.CF_IMAGE_MODEL||'').trim();
    return {
        accountId:String(env.CLOUDFLARE_ACCOUNT_ID||'').trim(),
        apiToken:String(env.CLOUDFLARE_API_TOKEN||'').trim(),
        model:IMAGE_MODEL_RE.test(requested)?requested:DEFAULT_IMAGE_MODEL,
        inputPx:positiveInt(env.CF_IMAGE_INPUT_PX,DEFAULT_IMAGE_INPUT_PX,1024),
        // Límites propios para no agotar los Neurons gratuitos: por defecto 20 imágenes al día y 20 s entre usos por persona.
        cooldownMs:positiveInt(env.IMG_COOLDOWN_SECONDS,20,3600)*1000,
        dailyLimit:positiveInt(env.IMG_DAILY_LIMIT,20,1000)
    };
}

// Texto de la imagen o instrucción de edición. Al generar, si no hay texto se usa el mensaje de texto citado.
export function buildImagePrompt(question,{editing=false,context=''}={}){
    const q=cleanText(question)||(editing?'':cleanText(context));
    if(!q)throw new UtilityError(editing?IMG_EDIT_USAGE:IMG_USAGE);
    if(Array.from(q).length>MAX_IMAGE_PROMPT_CHARS)throw new UtilityError('La descripción es demasiado larga (máximo '+MAX_IMAGE_PROMPT_CHARS+' caracteres).');
    return q;
}

// Tamaño de salida para una edición: conserva la proporción de la foto, lado mayor = max, múltiplos de 16 (mínimo 256).
export function outputSize(width,height,max=IMAGE_OUTPUT_PX){
    const k=max/Math.max(width,height);
    const snap=value=>Math.min(max,Math.max(256,Math.round(value*k/16)*16));
    return {width:snap(width),height:snap(height)};
}
