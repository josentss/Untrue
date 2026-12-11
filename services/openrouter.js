import {UtilityError} from '../core/utilityPolicy.js';
import {DEFAULT_MODEL,FALLBACK_MODEL,DEFAULT_MAX_TOKENS} from '../core/aiPolicy.js';
import {readBounded} from './socialHttp.js';

// Endpoint fijo: la clave solo se envía aquí y no se sigue ninguna redirección (redirect:'error').
export const OPENROUTER_URL='https://openrouter.ai/api/v1/chat/completions';

const isTimeout=e=>e?.name==='TimeoutError'||e?.name==='AbortError';
const dailyLimit=f=>f?.status===429&&/day|daily/i.test(f.detail||'');
const fatal=f=>[401,402,403].includes(f?.status)||dailyLimit(f);

async function request({apiKey,model,messages,maxTokens,timeout,fetcher}){
    let res;
    try{
        res=await fetcher(OPENROUTER_URL,{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(timeout),
            headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json','X-Title':'UntrueBot'},
            // reasoning.effort:'low' pide poco razonamiento a los modelos que lo soportan (p. ej. Nemotron 3 Ultra),
            // para que no agoten max_tokens pensando y devuelvan el contenido vacío. Los demás lo ignoran.
            body:JSON.stringify({model,messages,max_tokens:maxTokens,temperature:0.6,stream:false,reasoning:{effort:'low'}})
        });
    }catch(e){return {status:isTimeout(e)?'timeout':'network'};}
    try{
        if(!res.ok){
            let detail='';
            try{detail=String(JSON.parse(await readBounded(res,65536))?.error?.message||'');}catch{}
            return {status:res.status,detail};
        }
        const data=JSON.parse(await readBounded(res,1024*1024));
        // OpenRouter puede responder 200 con un error del proveedor dentro del cuerpo.
        if(data?.error)return {status:Number(data.error.code)||'upstream',detail:String(data.error.message||'')};
        const content=data?.choices?.[0]?.message?.content;
        const text=typeof content==='string'?content:Array.isArray(content)?content.map(p=>typeof p?.text==='string'?p.text:'').join(''):'';
        return text.trim()?{text}:{status:'empty'};
    }catch(e){return {status:isTimeout(e)?'timeout':'invalid'};}
}

const HINTS={
    401:'clave rechazada: revisar OPENROUTER_API_KEY en Railway',
    402:'saldo insuficiente o negativo: los modelos gratuitos también se bloquean con saldo negativo',
    403:'solicitud rechazada por OpenRouter: revisar la clave y sus restricciones',
    404:'modelo no disponible o sin endpoints; revisar OPENROUTER_MODEL y openrouter.ai/settings/privacy'
};
function failure(f,log){
    // Nunca se registran prompts, respuestas ni la clave.
    // El motivo lo redacta OpenRouter (p. ej. "free-models-per-day"); no contiene prompts ni claves.
    const reason=String(f.detail||'').replace(/\s+/g,' ').slice(0,200);
    log('IA: OpenRouter no respondió ('+f.status+')'+(HINTS[f.status]?': '+HINTS[f.status]:'')+(reason?' | motivo: '+reason:''));
    if(dailyLimit(f))return new UtilityError('Se agotó el límite diario gratuito de la IA. Intenta más tarde.');
    if(f.status===429)return new UtilityError('La IA está saturada en este momento. Intenta de nuevo en un minuto.');
    if([401,402,403].includes(f.status))return new UtilityError('La IA no está disponible en este momento.');
    return new UtilityError('La IA no pudo responder. Intenta de nuevo.');
}

/**
 * Pide una respuesta. Si el modelo configurado falla por algo transitorio (modelo retirado,
 * proveedor saturado, respuesta vacía, timeout), reintenta una vez con FALLBACK_MODEL (openrouter/free).
 * No reintenta con clave inválida, saldo negativo ni límite diario agotado.
 */
export async function askAi({apiKey,model=DEFAULT_MODEL,messages,maxTokens=DEFAULT_MAX_TOKENS,fetcher=fetch,totalTimeout=50000,log=console.warn}={}){
    if(!apiKey)throw new UtilityError('La IA no está configurada en este bot.');
    const deadline=Date.now()+totalTimeout;
    let last={status:'timeout'};
    // new Set evita pedir dos veces el mismo modelo si OPENROUTER_MODEL ya es openrouter/free.
    for(const candidate of [...new Set([model,FALLBACK_MODEL])]){
        // 30 s por intento deja al menos ~20 s para el reintento dentro de los 50 s totales.
        const timeout=Math.min(30000,deadline-Date.now());
        if(timeout<5000)break;
        const result=await request({apiKey,model:candidate,messages,maxTokens,timeout,fetcher});
        if(result.text)return result.text;
        last=result;
        // Diagnóstico por intento (solo modelo y estado; nunca prompts ni respuestas).
        log('IA: intento con '+candidate+' falló ('+result.status+')');
        if(fatal(last))break;
    }
    throw failure(last,log);
}
