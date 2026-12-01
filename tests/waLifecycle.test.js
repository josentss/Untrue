import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWaVersionStore} from '../core/waVersionStore.js';
import {createVersionRecovery} from '../core/waVersionRecovery.js';
import {finishWaShutdown} from '../core/waShutdown.js';
const logger={info(){},warn(){}};
const revision=[2,3000,1049999999];
async function temp(fn){const dir=await mkdtemp(join(tmpdir(),'untrue-lifecycle-'));try{await fn(dir);}finally{await rm(dir,{recursive:true,force:true});}}
test('confirmed revision survives new process policy; no network on ordinary startup',()=>temp(async dir=>{
    let calls=0;const store=createWaVersionStore(dir);
    const options={logger,store,fetchVersion:async()=>{calls++;return {isLatest:true,version:revision};}};
    const first=createVersionRecovery(options);
    assert.equal(await first.resolve(),undefined);
    first.rejected();assert.deepEqual(await first.resolve(),revision);
    assert.equal(await store.load(),undefined,'unconfirmed candidate must not persist');
    first.confirmed(revision);await first.flush();
    assert.deepEqual(await store.load(),revision);
    const restarted=createVersionRecovery(options);
    assert.deepEqual(await restarted.resolve(),revision);
    assert.equal(calls,1);
    restarted.rejected();await restarted.flush();
    assert.equal(await store.load(),undefined,'rejected revision must not survive restart');
}));
test('expired, future, malformed or oversized cache falls back without touching creds',()=>temp(async dir=>{
    const path=join(dir,'wa-web-version-rc14.json'),creds=join(dir,'creds.json');
    await writeFile(creds,'fixture-auth');
    let now=1000000;const store=createWaVersionStore(dir,{now:()=>now,ttl:100});
    await store.save(revision);assert.deepEqual(await store.load(),revision);
    now+=101;assert.equal(await store.load(),undefined);
    now-=102;assert.equal(await store.load(),undefined);
    for(const raw of ['{','{}',JSON.stringify({schema:1,version:[2,3000,-1],confirmedAt:now}),'x'.repeat(4097)]){
        await writeFile(path,raw);assert.equal(await store.load(),undefined);
    }
    await store.clear();assert.equal(await readFile(creds,'utf8'),'fixture-auth');
    assert.deepEqual(await readdir(dir),['creds.json']);
}));
test('optional revision cache failure does not block login or recovery',async()=>{
    const store={async load(){throw Error('disk');},async save(){throw Error('disk');},async clear(){throw Error('disk');}};
    const p=createVersionRecovery({store,logger,fetchVersion:async()=>({isLatest:true,version:revision})});
    assert.equal(await p.resolve(),undefined);
    p.rejected();assert.deepEqual(await p.resolve(),revision);
    p.confirmed(revision);await p.flush();
});
test('shutdown waits for socket termination before flushing auth and revision',async()=>{
    const events=[];let finish;
    const pending=finishWaShutdown({socket:{end(arg){assert.equal(arg,undefined);events.push('end');return new Promise(r=>{finish=r;});}},flushCredentials:async()=>{events.push('auth');},flushVersion:async()=>{events.push('version');}});
    assert.deepEqual(events,['end']);
    finish();await pending;
    assert.deepEqual(events,['end','auth','version']);
});
test('shutdown still flushes after failure and supports a missing socket',async()=>{
    const events=[];
    await assert.rejects(finishWaShutdown({socket:{async end(){throw Error('close');}},flushCredentials:async()=>{events.push('auth');},flushVersion:async()=>{events.push('version');}}),/close/);
    await finishWaShutdown({flushCredentials:async()=>{events.push('auth');},flushVersion:async()=>{events.push('version');}});
    assert.deepEqual(events,['auth','version','auth','version']);
});
