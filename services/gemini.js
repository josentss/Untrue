import {UtilityError} from '../core/utilityPolicy.js';
import {DEFAULT_VISION_MODEL,FALLBACK_VISION_MODEL,DEFAULT_VISION_MAX_TOKENS} from '../core/aiPolicy.js';
import {readBounded} from './socialHttp.js';

// Endpoint fijo: la clave solo viaja en la cabecera x-goog-api-key (nunca en la URL) y no se siguen redirecciones.
export const GEMINI_API_BASE='https://generativelanguage.googleapis.com/v1beta/models/';
export const geminiUrl=model=>GEMINI_API_BASE+encodeURIComponent(model)+':generateContent';

const isTimeout=e=>e?.name==='TimeoutError'||e?.name==='AbortError';
// Clave inválida (Gemini responde 400 con "API key not valid"), sin permiso o región no permitida.
const keyRejected=f=>[401,403].includes(f?.status)||(f?.status===400&&/api[ _]key/i.test(f.detail||''));
// Imagen o petición inválida, o bloqueada por seguridad: el modelo de respaldo fallaría igual.
const badRequest=f=>f?.status===400||f?.status==='blocked';
const fatal=f=>keyRejected(f)||badRequest(f);
// En Gemini las cuotas son por modelo: si un modelo agota su cupo diario, el otro todavía puede responder.
const dailyLimit=f=>f?.status===429&&/per ?day|daily/i.test(f.detail||'');

async function request({apiKey,model,system,text,image,maxTokens,timeout,fetcher}){
    let res;
    try{
        res=await fetcher(geminiUrl(model),{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(timeout),
            headers:{'x-goog-api-key':apiKey,'Content-Type':'application/json'},
            // La temperatura se deja por defecto: Google recomienda no bajarla en los modelos Gemini 3.
            body:JSON.stringify({
                systemInstruction:{parts:[{text:system}]},
                contents:[{role:'user',parts:[...(image?[{inlineData:{mimeType:image.mimeType,data:image.data}}]:[]),{text}]}],
                generationConfig:{maxOutputTokens:maxTokens}
            })
        });
    }catch(e){return {status:isTimeout(e)?'timeout':'network'};}
    try{
        if(!res.ok){
            let detail='';
            try{detail=String(JSON.parse(await readBounded(res,65536))?.error?.message||'');}catch{}
            return {status:res.status,detail};
        }
        const data=JSON.parse(await readBounded(res,1024*1024));
        if(data?.error)return {status:Number(data.error.code)||'upstream',detail:String(data.error.message||'')};
        if(data?.promptFeedback?.blockReason)return {status:'blocked',detail:String(data.promptFeedback.blockReason)};
        const parts=data?.candidates?.[0]?.content?.parts;
        // Se descartan las partes de razonamiento (thought:true) si el modelo las incluye.
        const text=Array.isArray(parts)?parts.filter(p=>!p?.thought).map(p=>typeof p?.text==='string'?p.text:'').join(''):'';
        return text.trim()?{text}:{status:'empty',detail:String(data?.candidates?.[0]?.finishReason||'')};
    }catch(e){return {status:isTimeout(e)?'timeout':'invalid'};}
}

const HINTS={
    403:'permiso denegado: revisar GEMINI_API_KEY y que Gemini esté disponible en tu región',
    404:'modelo no disponible: revisar GEMINI_MODEL'
};
function failure(f,log,isText){
    // Nunca se registran imágenes, prompts, respuestas ni la clave.
    const tag=isText?'IA texto':'IA imágenes';
    const reason=String(f.detail||'').replace(/AIza[0-9A-Za-z_-]{20,}/g,'[clave]').replace(/\s+/g,' ').slice(0,200);
    const hint=keyRejected(f)?'clave rechazada: revisar GEMINI_API_KEY en Railway':HINTS[f.status];
    log(tag+': Gemini no respondió ('+f.status+')'+(hint?': '+hint:'')+(reason?' | motivo: '+reason:''));
    if(keyRejected(f))return new UtilityError(isText?'La IA no está disponible en este momento.':'La IA de imágenes no está disponible en este momento.');
    if(dailyLimit(f))return new UtilityError(isText?'Se agotó el límite diario gratuito de la IA. Intenta más tarde.':'Se agotó el límite diario gratuito del análisis de imágenes. Intenta más tarde.');
    if(f.status===429)return new UtilityError('La IA está saturada en este momento. Intenta de nuevo en un minuto.');
    if(badRequest(f))return Object.assign(new UtilityError(isText?'No puedo responder a esa solicitud.':'No pude analizar esa imagen. Prueba con otra foto más clara.'),{blocked:f.status==='blocked'});
    return new UtilityError(isText?'La IA no pudo responder. Intenta de nuevo.':'La IA no pudo analizar la imagen. Intenta de nuevo.');
}

/**
 * Pregunta a Gemini, con imagen o solo texto (image:null y fallbackModel a elección).
 * Con imagen: Si el modelo configurado falla por algo transitorio (modelo retirado,
 * cuota agotada, saturación, respuesta vacía, timeout), reintenta una vez con FALLBACK_VISION_MODEL.
 * No reintenta con clave inválida, imagen rechazada o contenido bloqueado.
 * `image` es {mimeType,data} con data en base64.
 */
export async function askGemini({apiKey,model=DEFAULT_VISION_MODEL,system,text,image,maxTokens=DEFAULT_VISION_MAX_TOKENS,fetcher=fetch,totalTimeout=60000,log=console.warn,fallbackModel=FALLBACK_VISION_MODEL}={}){
    const isText=image===null;
    if(!apiKey)throw new UtilityError(isText?'La IA no está configurada en este bot.':'El análisis de imágenes no está configurado en este bot.');
    if(!isText&&(!image?.data||!image?.mimeType))throw new UtilityError('No se pudo leer la imagen.');
    const deadline=Date.now()+totalTimeout;
    let last={status:'timeout'};
    // new Set evita pedir dos veces el mismo modelo si GEMINI_MODEL ya es el de respaldo.
    for(const candidate of [...new Set([model,fallbackModel])]){
        // 35 s por intento deja al menos ~25 s para el reintento dentro de los 60 s totales.
        const timeout=Math.min(35000,deadline-Date.now());
        if(timeout<5000)break;
        const result=await request({apiKey,model:candidate,system,text,image,maxTokens,timeout,fetcher});
        if(result.text)return result.text;
        last=result;
        // Diagnóstico por intento (solo modelo y estado; nunca imágenes ni respuestas).
        log((isText?'IA texto':'IA imágenes')+': intento con '+candidate+' falló ('+result.status+')');
        if(fatal(last))break;
    }
    throw failure(last,log,isText);
}
