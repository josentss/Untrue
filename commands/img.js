import {quotedText} from '../core/urls.js';
import {senderIdentity} from '../core/identity.js';
import {UtilityError} from '../core/utilityPolicy.js';
import {AiLimiter} from '../core/aiPolicy.js';
import {imageConfig,buildImagePrompt} from '../core/imagePolicy.js';
import {generateImage} from '../services/cloudflareImage.js';
import {findImageTarget,downloadImage} from './ia.js';

// #img <descripción>                       -> genera una imagen.
// Foto (o respuesta a una foto) + #img <instrucción> -> edita esa foto.
export function createImgCommand({getConfig=imageConfig,generate=generateImage,findImage=findImageTarget,loadImage=downloadImage,limiter}={}){
    const initial=getConfig();
    // Límite propio (distinto al de #ia): protege los Neurons gratuitos de Cloudflare.
    const gate=limiter||new AiLimiter({cooldownMs:initial.cooldownMs,dailyLimit:initial.dailyLimit,maxActive:2,label:'#img'});
    return async function imgCommand(sock,m,args=[]){
        let release;
        try{
            const config=getConfig();
            // Sin credenciales el comando se desactiva solo; el resto del bot no se ve afectado.
            if(!config.accountId||!config.apiToken)throw new UtilityError('La generación de imágenes no está configurada en este bot.');
            const found=findImage(m);
            const prompt=buildImagePrompt(args.join(' '),{editing:Boolean(found),context:quotedText(m)});
            release=gate.acquire(senderIdentity(m.key)||m.key.participant||m.key.remoteJid);
            let image;
            if(found){
                const loaded=await loadImage(found);
                image=Buffer.from(loaded.data,'base64');
            }
            const result=await generate({accountId:config.accountId,apiToken:config.apiToken,model:config.model,inputPx:config.inputPx,prompt,image});
            await sock.sendMessage(m.key.remoteJid,{image:result.image,mimetype:result.mimeType},{quoted:m});
        }catch(e){
            await sock.sendMessage(m.key.remoteJid,{text:e instanceof UtilityError?e.message:'La generación de imágenes no está disponible en este momento.'},{quoted:m});
            return false;
        }finally{release?.();}
    };
}
export const imgCommand=createImgCommand();
