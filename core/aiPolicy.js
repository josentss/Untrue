import {positiveInt} from './config.js';
import {UtilityError,cleanText} from './utilityPolicy.js';

// OpenRouter es el RESPALDO de texto (el principal es Gemini). Modelo gratuito por defecto: Nemotron 3.5 Super VL.
// Los modelos ":free" rotan o desaparecen: se cambia con OPENROUTER_MODEL en Railway, sin tocar el código.
// Si falla, services/openrouter.js reintenta una vez con FALLBACK_MODEL (openrouter/free).
export const DEFAULT_MODEL='nvidia/nemotron-3.5-super-vl:free';
export const FALLBACK_MODEL='openrouter/free';
// Un modelo de razonamiento gasta tokens pensando antes de responder; con un tope bajo puede devolver
// el contenido vacío. 1500 deja margen para razonar un poco y responder en menos de ~1200 caracteres.
export const DEFAULT_MAX_TOKENS=1500;
// Gemini (capa gratuita de Google AI Studio): texto e imágenes. Las cuotas son por modelo, así que el texto
// usa solo Flash-Lite (cupo diario alto) y deja el cupo pequeño de Flash para los ejercicios en fotos.
// gemini-2.5-* está deprecado para proyectos nuevos; estos dos son de la capa gratuita actual.
// Si Google los retira, basta con cambiar GEMINI_MODEL en Railway.
export const DEFAULT_VISION_MODEL='gemini-3.8-flash';
export const FALLBACK_VISION_MODEL='gemini-3.5-flash-lite';
// En Gemini los tokens de razonamiento cuentan dentro del máximo de salida; un ejercicio paso a paso necesita margen.
export const DEFAULT_VISION_MAX_TOKENS=3000;
export const DEFAULT_TEXT_MODEL='gemini-3.5-flash-lite';
export const DEFAULT_TEXT_MAX_TOKENS=3000;
export const MAX_IMAGE_BYTES=8*1024*1024;
export const IMAGE_MIMES=Object.freeze(['image/jpeg','image/png','image/webp','image/heic','image/heif']);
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

const DEFAULT_IMAGE_QUESTION='Resuelve los ejercicios de la imagen paso a paso. Si no hay ejercicios, describe la imagen y explica lo importante.';
const VISION_SYSTEM_PROMPT=[
    'Eres UntrueBot, un asistente útil dentro de WhatsApp.',
    'Responde siempre en el idioma del usuario (español por defecto).',
    'El usuario te envía una imagen. Si contiene ejercicios o problemas (matemáticas, física, química, etc.), resuélvelos paso a paso de forma clara y destaca el resultado final de cada uno. Si es otra cosa, responde lo que el usuario pregunte sobre ella.',
    'Si una parte de la imagen es ilegible o ambigua, dilo en lugar de adivinar.',
    'Usa solo formato WhatsApp: *negrita* y _cursiva_. Escribe las fórmulas en texto plano (por ejemplo x^2 + 3x = 0, sqrt(x), a/b). Nada de LaTeX, encabezados # ni tablas.',
    'Sé conciso: no repitas el enunciado completo.'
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

// Configuración de Gemini, aparte de aiConfig para no mezclar su clave con la de OpenRouter.
export function visionConfig(env=process.env){
    const requested=String(env.GEMINI_MODEL||'').trim();
    const model=/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/.test(requested)?requested:DEFAULT_VISION_MODEL;
    const requestedText=String(env.GEMINI_TEXT_MODEL||'').trim();
    const textModel=/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/.test(requestedText)?requestedText:DEFAULT_TEXT_MODEL;
    return {
        textModel,
        apiKey:String(env.GEMINI_API_KEY||'').trim(),
        model,
        maxTokens:positiveInt(env.IA_VISION_MAX_TOKENS,DEFAULT_VISION_MAX_TOKENS,8000)
    };
}

const firstChars=(text,count)=>Array.from(text).slice(0,count).join('');

// Pregunta del usuario (opcional) + texto citado (opcional) que acompañan a la imagen.
export function buildVisionPrompt(question,context=''){
    const q=cleanText(question),c=firstChars(cleanText(context),MAX_CONTEXT_CHARS);
    if(Array.from(q).length>MAX_QUESTION_CHARS)throw new UtilityError('La pregunta es demasiado larga (máximo '+MAX_QUESTION_CHARS+' caracteres).');
    const parts=[];
    if(c)parts.push('Texto citado:\n"""\n'+c+'\n"""');
    parts.push(q||DEFAULT_IMAGE_QUESTION);
    return {system:VISION_SYSTEM_PROMPT,text:parts.join('\n\n')};
}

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
    constructor({cooldownMs=10000,dailyLimit=0,maxActive=2,now=Date.now,label='#ia'}={}){
        this.cooldownMs=cooldownMs;this.dailyLimit=dailyLimit;this.maxActive=maxActive;this.now=now;this.label=label;
        this.active=0;this.last=new Map();this.day='';this.count=0;
    }
    acquire(userId){
        const t=this.now(),day=new Date(t).toISOString().slice(0,10);
        if(day!==this.day){this.day=day;this.count=0;}
        const previous=this.last.get(userId);
        if(previous!==undefined&&t-previous<this.cooldownMs)throw new UtilityError('Espera '+Math.ceil((this.cooldownMs-(t-previous))/1000)+' s antes de volver a usar '+this.label+'.');
        if(this.active>=this.maxActive)throw new UtilityError('La IA está ocupada. Intenta de nuevo en unos segundos.');
        if(this.dailyLimit&&this.count>=this.dailyLimit)throw new UtilityError('Se alcanzó el límite diario de '+this.label+'. Intenta mañana.');
        this.active++;this.count++;
        this.last.delete(userId);this.last.set(userId,t);
        if(this.last.size>1000)for(const [id,time] of this.last){if(t-time<this.cooldownMs)break;this.last.delete(id);}
        let released=false;
        return ()=>{if(!released){released=true;this.active--;}};
    }
}
