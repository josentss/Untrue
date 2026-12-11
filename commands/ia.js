import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {quotedText} from '../core/urls.js';
import {senderIdentity} from '../core/identity.js';
import {selectMedia,MediaError} from '../core/mediaTarget.js';
import {UtilityError,textChunks} from '../core/utilityPolicy.js';
import {AiLimiter,aiConfig,visionConfig,buildMessages,buildVisionPrompt,cleanAnswer,IMAGE_MIMES,MAX_IMAGE_BYTES} from '../core/aiPolicy.js';
import {askAi} from '../services/openrouter.js';
import {askGemini} from '../services/gemini.js';

// Detecta (sin descargar nada) si el mensaje trae una imagen, directa o citada.
// Devuelve null si no hay imagen; los stickers, videos, audios y documentos que no son imagen cuentan como "sin imagen".
export function findImageTarget(m){
    let target;
    try{target=selectMedia(m);}
    catch(e){if(e instanceof MediaError)return null;throw e;}
    if(target.kind!=='image')return null;
    const mimeType=String(target.media.mimetype||'').split(';')[0].toLowerCase();
    if(!IMAGE_MIMES.includes(mimeType))throw new UtilityError('Formato de imagen no compatible. Usa JPG, PNG o WebP.');
    return {target,mimeType};
}

// Descarga la imagen con los mismos límites y utilidades que usa #tot, y la devuelve en base64 para Gemini.
// Las importaciones son diferidas para que cargar este comando no arrastre Baileys ni ffmpeg hasta que haga falta.
export async function downloadImage({target,mimeType}){
    const [{withTemp},{downloadToFile},{maxInputBytes}]=await Promise.all([
        import('../core/process.js'),import('../services/mediaDownload.js'),import('../core/config.js')
    ]);
    try{
        return await withTemp(async dir=>{
            const path=join(dir,'image');
            await downloadToFile(target,path,{limit:Math.min(maxInputBytes,MAX_IMAGE_BYTES)});
            return {mimeType,data:(await readFile(path)).toString('base64')};
        });
    }catch(e){
        if(e instanceof MediaError)throw new UtilityError(/grande/i.test(e.message)?'La imagen es demasiado grande (máximo 8 MB).':e.message);
        throw e;
    }
}

export function createIaCommand({getConfig=aiConfig,getVisionConfig=visionConfig,ask=askAi,askVision=askGemini,findImage=findImageTarget,loadImage=downloadImage,limiter}={}){
    const initial=getConfig();
    const gate=limiter||new AiLimiter({cooldownMs:initial.cooldownMs,dailyLimit:initial.dailyLimit});
    return async function iaCommand(sock,m,args=[]){
        let release;
        try{
            const config=getConfig();
            const found=findImage(m);
            const question=args.join(' '),context=quotedText(m);
            const who=senderIdentity(m.key)||m.key.participant||m.key.remoteJid;
            let raw;
            if(found){
                // Con imagen: Gemini (Nemotron solo entiende texto).
                const vision=getVisionConfig();
                if(!vision.apiKey)throw new UtilityError('El análisis de imágenes no está configurado en este bot.');
                const prompt=buildVisionPrompt(question,context);
                release=gate.acquire(who);
                const image=await loadImage(found);
                raw=await askVision({apiKey:vision.apiKey,model:vision.model,maxTokens:vision.maxTokens,system:prompt.system,text:prompt.text,image});
            }else{
                // Sin imagen: OpenRouter, igual que antes.
                // Sin clave el comando se desactiva solo; el resto del bot no se ve afectado.
                if(!config.apiKey)throw new UtilityError('La IA no está configurada en este bot.');
                const messages=buildMessages(question,context);
                release=gate.acquire(who);
                raw=await ask({apiKey:config.apiKey,model:config.model,maxTokens:config.maxTokens,messages});
            }
            const answer=cleanAnswer(raw);
            if(!answer)throw new UtilityError('La IA no pudo responder. Intenta de nuevo.');
            for(const part of textChunks(answer))await sock.sendMessage(m.key.remoteJid,{text:part},{quoted:m});
        }catch(e){
            await sock.sendMessage(m.key.remoteJid,{text:e instanceof UtilityError?e.message:'La IA no está disponible en este momento.'},{quoted:m});
            return false;
        }finally{release?.();}
    };
}
export const iaCommand=createIaCommand();
