// Prefer a recently confirmed revision if available; otherwise use Baileys' default.
// Only a 405 rejection triggers a bounded network refresh.
export function validWaVersion(value){
    return Array.isArray(value)&&value.length===3&&value.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=0xffffffff)&&value[0]===2&&value[1]>0&&value[2]>0;
}
export function createVersionRecovery({fetchVersion,logger,store,maxRejections=3}){
    let version,refresh=false,rejections=0,loaded=false;
    let writes=Promise.resolve();
    function persist(fn){
        if(!store)return;
        writes=writes.then(fn).catch(()=>logger.warn('No se pudo actualizar la caché de revisión WhatsApp Web; sesión intacta'));
    }
    return {
        rejected(){
            rejections++;
            // A rejected revision must not be preferred on the next process start.
            persist(()=>store.clear());
            refresh=rejections<maxRejections;
            return refresh;
        },
        connected(){
            rejections=0;
            refresh=false;
        },
        confirmed(used){
            if(!validWaVersion(used))return;
            const copy=[...used];
            persist(()=>store.save(copy));
        },
        async flush(){await writes;},
        async resolve(){
            if(!loaded){
                loaded=true;
                if(store)try{
                    const saved=await store.load();
                    if(validWaVersion(saved)){
                        version=[...saved];
                        logger.info({version:version.join('.')},'Versión WhatsApp Web confirmada recuperada del volumen');
                    }
                }catch{logger.warn('No se pudo leer la caché de revisión WhatsApp Web; se usará la versión incluida');}
            }
            if(!refresh)return version;
            await writes;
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
