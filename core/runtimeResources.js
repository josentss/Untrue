import {performance} from 'node:perf_hooks';
export function createResourceSampler({now=()=>performance.now(),cpu=()=>process.cpuUsage(),memory=()=>process.memoryUsage()}={}) {
    let at=now(),previous=cpu();
    return ()=>{
        const time=now(),current=cpu(),usage=memory();
        const elapsed=time-at;
        const used=(current.user-previous.user)+(current.system-previous.system);
        at=time;previous=current;
        const mib=n=>Math.round(n/1048576*10)/10;
        return {rssMiB:mib(usage.rss),heapUsedMiB:mib(usage.heapUsed),externalMiB:mib(usage.external),
            cpuPercent:elapsed>0?Math.round(Math.max(0,used)/1000/elapsed*1000)/10:null,
            uptimeSeconds:Math.floor(process.uptime())};
    };
}
