import {quotedText} from '../core/urls.js';
import {senderIdentity} from '../core/identity.js';
import {UtilityError,textChunks} from '../core/utilityPolicy.js';
import {AiLimiter,aiConfig,buildMessages,cleanAnswer} from '../core/aiPolicy.js';
import {askAi} from '../services/openrouter.js';

export function createIaCommand({getConfig=aiConfig,ask=askAi,limiter}={}){
    const initial=getConfig();
    const gate=limiter||new AiLimiter({cooldownMs:initial.cooldownMs,dailyLimit:initial.dailyLimit});
    return async function iaCommand(sock,m,args=[]){
        let release;
        try{
            const config=getConfig();
            // Sin clave el comando se desactiva solo; el resto del bot no se ve afectado.
            if(!config.apiKey)throw new UtilityError('La IA no está configurada en este bot.');
            const messages=buildMessages(args.join(' '),quotedText(m));
            release=gate.acquire(senderIdentity(m.key)||m.key.participant||m.key.remoteJid);
            const answer=cleanAnswer(await ask({apiKey:config.apiKey,model:config.model,maxTokens:config.maxTokens,messages}));
            if(!answer)throw new UtilityError('La IA no pudo responder. Intenta de nuevo.');
            for(const part of textChunks(answer))await sock.sendMessage(m.key.remoteJid,{text:part},{quoted:m});
        }catch(e){
            await sock.sendMessage(m.key.remoteJid,{text:e instanceof UtilityError?e.message:'La IA no está disponible en este momento.'},{quoted:m});
            return false;
        }finally{release?.();}
    };
}
export const iaCommand=createIaCommand();
