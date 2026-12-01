import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,access,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {JobQueue} from '../core/queue.js';
import {createTempManager} from '../core/tempManager.js';
import {run,processSnapshot} from '../core/process.js';
import {createResourceSampler} from '../core/runtimeResources.js';
import {StatsManager} from '../commands/stats.js';

test('separate lanes, saturation, old generation cancellation and shutdown',async()=>{
    const media=new JobQueue(1,2), light=new JobQueue(1,1);
    let release,staleRan=false;
    const active=media.run(()=>new Promise(r=>{release=r;}),{scope:1});
    const stale=media.run(()=>{staleRan=true;},{scope:1});
    const staleResult=assert.rejects(stale,{code:'QUEUE_CANCELLED'});
    const next=media.run(()=>42,{scope:2});
    await assert.rejects(media.run(()=>0),{code:'QUEUE_BUSY'});
    assert.equal(await light.run(()=>7),7);
    media.cancelPending(1);await staleResult;
    assert.equal(media.snapshot().waiting,1);
    release();await active;assert.equal(await next,42);
    assert.equal(staleRan,false);
    const hold=media.run(()=>new Promise(r=>{release=r;}));
    const queued=media.run(()=>0);
    const cancelled=assert.rejects(queued,{code:'QUEUE_CANCELLED'});
    await Promise.resolve();media.close();await cancelled;
    await assert.rejects(media.run(()=>0),{code:'QUEUE_CANCELLED'});
    release();await hold;
    assert.equal(media.snapshot().active,0);
    assert.equal(media.snapshot().cancelled,2);
});
test('queued job expires without running; failure releases capacity',async()=>{
    const q=new JobQueue(1,1,20);let release,ran=false;
    const hold=q.run(()=>new Promise(r=>{release=r;}));
    const expired=assert.rejects(q.run(()=>{ran=true;}),{code:'QUEUE_EXPIRED'});
    await delay(50);await expired;release();await hold;
    assert.equal(ran,false);assert.equal(q.snapshot().expired,1);
    await assert.rejects(q.run(()=>{throw Error('failure');}),/failure/);
    assert.equal(await q.run(()=>8),8);
    assert.equal(q.snapshot().active,0);
});
test('many mixed jobs leave no pending entries or capacity leaks',async()=>{
    const q=new JobQueue(3,12);let peak=0,active=0;
    for(let batch=0;batch<20;batch++){
        await Promise.allSettled(Array.from({length:15},(_,i)=>q.run(async()=>{
            active++;peak=Math.max(peak,active);
            try{await Promise.resolve();if(i%3===0)throw Error('fixture');}
            finally{active--;}
        })));
    }
    assert.equal(peak,3);assert.equal(q.snapshot().waiting,0);assert.equal(q.snapshot().active,0);
    assert.equal(q.snapshot().accepted,300);assert.equal(q.snapshot().failed,100);
});
async function fixture(fn){
    const dir=await mkdtemp(join(tmpdir(),'untrue-resource-test-'));
    try{await fn(dir);}finally{await rm(dir,{recursive:true,force:true});}
}
test('temp cleanup protects auth, including ancestor and symlink overlap',()=>fixture(async base=>{
    const auth=join(base,'sessions');await mkdir(auth);
    const creds=join(auth,'creds.json');await writeFile(creds,'fixture');
    const alias=join(base,'alias');await symlink(auth,alias,'dir');
    for(const root of [auth,join(auth,'temp'),base,alias]){
        const manager=createTempManager({root,auth});
        await assert.rejects(manager.withTemp(()=>assert.fail('must not run')),{code:'TEMP_AUTH_OVERLAP'});
    }
    assert.equal(await readFile(creds,'utf8'),'fixture');
}));
test('temp cleanup retries only owned failures and preserves original error',()=>fixture(async base=>{
    const auth=join(base,'sessions'),root=join(base,'temp');
    await mkdir(auth);await mkdir(root);const unrelated=join(root,'job-unrelated');await mkdir(unrelated);
    let fail=true,path;
    const manager=createTempManager({root,auth,remove:async(p,o)=>{if(fail)throw Error('fixture');return rm(p,o);}});
    await assert.rejects(manager.withTemp(async d=>{path=d;throw Error('original');}),/original/);
    assert.equal(manager.snapshot().pendingCleanup,1);await access(path);
    fail=false;await manager.sweep();
    await assert.rejects(access(path));await access(unrelated);
    assert.equal(manager.snapshot().pendingCleanup,0);
    await manager.withTemp(async d=>{await access(d);assert.equal(manager.snapshot().active,1);});
    assert.equal(manager.snapshot().active,0);
}));
test('process metrics and byte limits, multibyte output and pre-abort',async()=>{
    const controller=new AbortController();controller.abort(Error('pre-abort'));
    await assert.rejects(run(process.execPath,['-e','throw Error()'],{signal:controller.signal}),/pre-abort/);
    const result=await run(process.execPath,['-e',"process.stdout.write(Buffer.from([0xc3]));setTimeout(()=>process.stdout.write(Buffer.from([0xa9])),10)"]);
    assert.equal(result.stdout,'é');
    await assert.rejects(run(process.execPath,['-e',"console.log('é'.repeat(20))"],{maxOutput:30}),/demasiado grande/);
    assert.equal(processSnapshot().activeChildren,0);
});
test('resource sampler measures CPU delta and separates memory values',()=>{
    let time=1000,used=0;
    const sample=createResourceSampler({now:()=>time,cpu:()=>({user:used,system:0}),memory:()=>({rss:10485760,heapUsed:2097152,external:1048576})});
    time+=2000;used+=1000000;
    const r=sample();assert.equal(r.cpuPercent,50);assert.equal(r.rssMiB,10);assert.equal(r.heapUsedMiB,2);assert.equal(r.externalMiB,1);
});
test('stats cardinality remains bounded and reset removes saturation',()=>{
    const stats=new StatsManager(2);
    for(const id of ['a','b','a'])stats.recordCommand('s',id);
    assert.equal(stats.getStats().usersLowerBound,false);
    stats.recordCommand('s','c');
    assert.equal(stats.getStats().uniqueUsers,2);assert.equal(stats.getStats().usersLowerBound,true);
    assert.equal(stats.getStats().totalCommands,4);
    stats.resetStats();assert.equal(stats.getStats().uniqueUsers,0);assert.equal(stats.getStats().usersLowerBound,false);
});
