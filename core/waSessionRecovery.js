// Baileys rc14 maps unknown stream errors and some socket errors to
// badSession (500). A 500 alone is not proof of corrupt authentication.
// Limit bursts of recoveries even if a socket briefly reaches "open".
export function disconnectCategory(error){
    const message=error?.message;
    if(message==='Stream Errored (ack)')return 'stream_ack';
    if(typeof message==='string'&&message.startsWith('Stream Errored ('))return 'stream_error';
    if(message==='Connection Failure')return 'connection_failure';
    if(typeof message==='string'&&message.startsWith('WebSocket Error'))return 'websocket_error';
    return 'unknown';
}
export function createSessionRecovery({now=Date.now,stableMs=5*60*1000,delays=[5000,15000,30000]}={}){
    let count=0,openedAt=null;
    return {
        connected(){openedAt=now();},
        closed(code){
            const time=now();
            const connectedMs=openedAt===null?null:Math.max(0,time-openedAt);
            openedAt=null;
            if(connectedMs!==null&&connectedMs>=stableMs)count=0;
            if(code!==500)return null;
            if(count>=delays.length)return {retry:false,attempt:count,connectedMs};
            const delay=delays[count++];
            return {retry:true,attempt:count,delay,connectedMs};
        }
    };
}
