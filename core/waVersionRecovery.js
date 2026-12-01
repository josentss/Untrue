// Keep Baileys' bundled protocol on normal connections. Only a 405 rejection
// triggers a bounded compatibility refresh, using the installed Baileys helper.
export function validWaVersion(value){
    return Array.isArray(value)&&value.length===3&&value.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=0xffffffff)&&value[0]===2&&value[1]>0&&value[2]>0;
}
export function createVersionRecovery({fetchVersion,logger,maxRejections=3}){
    let version,refresh=false,rejections=0;
    return {
        rejected(){
            rejections++;
            refresh=rejections<maxRejections;
            return refresh;
        },
        connected(){
            rejections=0;
            refresh=false;
        },
        async resolve(){
            if(!refresh)return version;
            refresh=false;
            try{
                const result=await fetchVersion({signal:AbortSignal.timeout(8000),redirect:'error'});
                if(result?.isLatest!==true||!validWaVersion(result.version))throw Error('Unavailable revision');
                version=[...result.version];
                logger.info({version:version.join('.')},'Versión WhatsApp Web actualizada tras rechazo 405');
            }catch{
                logger.warn('No se pudo consultar la revisión de WhatsApp Web; se conserva la versión anterior');
            }
            return version;
        }
    };
}
