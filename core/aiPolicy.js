import {positiveInt} from './config.js';
import {UtilityError,cleanText} from './utilityPolicy.js';

// Modelo por defecto: Nemotron 3 Ultra (gratuito, de razonamiento, servido por un solo proveedor).
// Los modelos ":free" individuales rotan o desaparecen; por eso, si falla, services/openrouter.js
// reintenta una vez con FALLBACK_MODEL (openrouter/free elige por sí mismo entre los gratuitos disponibles).
export const DEFAULT_MODEL='nvidia/nemotron-3-ultra-550b-a55b:free';
export const FALLBACK_MODEL='openrouter/free';
// Un modelo de razonamiento gasta tokens pensando antes de responder; con un tope bajo puede devolver
// el contenido vacío. 1500 deja margen para razonar un poco y responder en menos de ~1200 caracteres.
export const DEFAULT_MAX_TOKENS=1500;
export const MAX_QUESTION_CHARS=2000;
export const MAX_CONTEXT_CHARS=4000;
export const USAGE='Escribe tu pregunta: #ia ¿Qué es la fotosíntesis?\nO responde a un mensaje con #ia para que lo explique o responda.';

const SYSTEM_PROMPT=[
    'Eres UntrueBot, un asistente útil dentro de WhatsApp.',
    'Responde siempre en el idioma del usuario (español por defecto).',
    'Sé claro, directo y útil. Razona internamente cuando haga falta, pero no muestres el razonamiento.',
    'Respuestas normalmente cortas (menos de 1200 caracteres) salvo que se pida más detalle.',
    'Usa solo formato WhatsApp: *negrita* y _cursiva_. Nada de encabezados #, tablas ni LaTeX.',
    'No tienes acceso a internet ni a datos en tiempo real. Si no sabes algo o puede haber cambiado, dilo. No inventes datos.'
].join(' ');

export function aiConfig(env=process.env){
    const requested=String(env.OPENROUTER_MODEL||'').trim();
    const model=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(requested)?requested:DEFAULT_MODEL;
    const daily=Number(env.IA_DAILY_LIMIT);
    return {
        apiKey:String(env.OPENROUTER_API_KEY||'').trim(),
        model,
        maxTokens:positiveInt(env.IA_MAX_TOKENS,DEFAULT_MAX_TOKENS,2000),
        cooldownMs:positiveInt(env.IA_COOLDOWN_SECONDS,10,3600)*1000,
        dailyLimit:Number.isSafeInteger(daily)&&daily>0?daily:0
    };
}

const firstChars=(text,count)=>Array.from(text).slice(0,count).join('');

export function buildMessages(question,context=''){
    const q=cleanText(question),c=firstChars(cleanText(context),MAX_CONTEXT_CHARS);
    if(!q&&!c)throw new UtilityError(USAGE);
    if(Array.from(q).length>MAX_QUESTION_CHARS)throw new UtilityError('La pregunta es demasiado larga (máximo '+MAX_QUESTION_CHARS+' caracteres).');
    const content=c?'Mensaje citado:\n"""\n'+c+'\n"""\n\n'+(q||'Explica o responde a este mensaje.'):q;
    return [{role:'system',content:SYSTEM_PROMPT},{role:'user',content}];
}

// Algunos modelos devuelven su razonamiento entre <think> y markdown estándar; WhatsApp usa otro formato.
export function cleanAnswer(raw){
    let text=typeof raw==='string'?raw:'';
    text=text.replace(/<think>[\s\S]*?<\/think>/gi,'').replace(/<think>[\s\S]*$/i,'');
    text=text.replace(/\*\*(.+?)\*\*/g,'*$1*').replace(/^#{1,6}\s+(.+)$/gm,'*$1*');
    return cleanText(text);
}

// Protege la cuota gratuita (20 solicitudes/min y 50 o 1000/día en OpenRouter) y la cola ligera del bot.
export class AiLimiter{
    constructor({cooldownMs=10000,dailyLimit=0,maxActive=2,now=Date.now}={}){
        this.cooldownMs=cooldownMs;this.dailyLimit=dailyLimit;this.maxActive=maxActive;this.now=now;
        this.active=0;this.last=new Map();this.day='';this.count=0;
    }
    acquire(userId){
        const t=this.now(),day=new Date(t).toISOString().slice(0,10);
        if(day!==this.day){this.day=day;this.count=0;}
        const previous=this.last.get(userId);
        if(previous!==undefined&&t-previous<this.cooldownMs)throw new UtilityError('Espera '+Math.ceil((this.cooldownMs-(t-previous))/1000)+' s antes de volver a usar #ia.');
        if(this.active>=this.maxActive)throw new UtilityError('La IA está ocupada. Intenta de nuevo en unos segundos.');
        if(this.dailyLimit&&this.count>=this.dailyLimit)throw new UtilityError('Se alcanzó el límite diario de #ia. Intenta mañana.');
        this.active++;this.count++;
        this.last.delete(userId);this.last.set(userId,t);
        if(this.last.size>1000)for(const [id,time] of this.last){if(t-time<this.cooldownMs)break;this.last.delete(id);}
        let released=false;
        return ()=>{if(!released){released=true;this.active--;}};
    }
}
