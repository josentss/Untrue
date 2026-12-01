// Compatibility shim for rc14: upstream issue #2858 and proposed PR #2866.
 // Acknowledge transport status stanzas, without decoding or reading statuses.
export function installStatusAck(sock,logger){
    if(typeof sock.ws?.on!=='function'||typeof sock.ws.listenerCount!=='function'||typeof sock.sendMessageAck!=='function')return false;
    if(sock.ws.listenerCount('CB:status')>0)return false;
    let reported=false;
    sock.ws.on('CB:status',async node=>{
        if(node?.tag!=='status'||typeof node.attrs?.id!=='string'||!node.attrs.id||typeof node.attrs?.from!=='string'||!node.attrs.from)return;
        try{
            await sock.sendMessageAck(node);
            if(!reported){reported=true;logger.info('Confirmación de evento interno de estado enviada');}
        }catch{
            logger.warn('No se pudo confirmar evento interno de estado');
        }
    });
    return true;
}
// Socket open and completion of pending notifications are separate events.
export function createReceiveHealth({maxRecoveries=2}={}){
    let open=false,pending=false,recoveries=0;
    return {
        resetSocket(){open=false;pending=false;},
        update(update){
            if(update.connection==='open')open=true;
            if(update.receivedPendingNotifications===true)pending=true;
            if(open&&pending){recoveries=0;return 'ready';}
            return open?'synchronizing':'waiting';
        },
        timeout(){
            if(!open||pending)return 'ignore';
            if(recoveries>=maxRecoveries)return 'attention';
            recoveries++;return 'retry';
        }
    };
}
