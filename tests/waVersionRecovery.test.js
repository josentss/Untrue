import test from 'node:test';
import assert from 'node:assert/strict';
import {createVersionRecovery,validWaVersion} from '../core/waVersionRecovery.js';
const logger={info(){},warn(){}};
const revision=[2,3000,1049999999];
test('normal connect never fetches a revision; 405 refreshes and caches it',async()=>{
    let calls=0;
    const policy=createVersionRecovery({logger,fetchVersion:async options=>{
        calls++;assert.ok(options.signal instanceof AbortSignal);assert.equal(options.redirect,'error');
        return {isLatest:true,version:revision};
    }});
    assert.equal(await policy.resolve(),undefined);assert.equal(calls,0);
    assert.equal(policy.rejected(),true);
    assert.deepEqual(await policy.resolve(),revision);assert.equal(calls,1);
    policy.connected();
    assert.deepEqual(await policy.resolve(),revision);assert.equal(calls,1);
    assert.equal(policy.rejected(),true);
    assert.deepEqual(await policy.resolve(),revision);assert.equal(calls,2);
});
test('invalid or unavailable revision does not replace existing version',async()=>{
    let calls=0;
    const policy=createVersionRecovery({logger,fetchVersion:async()=>{
        calls++;if(calls===1)return {version:revision,isLatest:true};
        if(calls===2)return {version:[2,3000,1],isLatest:false};
        throw Error('network');
    }});
    policy.rejected();await policy.resolve();policy.connected();
    policy.rejected();assert.deepEqual(await policy.resolve(),revision);
    policy.rejected();assert.deepEqual(await policy.resolve(),revision);
    assert.equal(policy.rejected(),false);
    assert.equal(calls,3);
});
test('repeated 405 stops recovery after two refresh attempts; success resets budget',async()=>{
    let calls=0;
    const policy=createVersionRecovery({logger,fetchVersion:async()=>{calls++;return {isLatest:false,version:revision};}});
    for(let i=0;i<2;i++){assert.equal(policy.rejected(),true);assert.equal(await policy.resolve(),undefined);}
    assert.equal(policy.rejected(),false);assert.equal(calls,2);
    policy.connected();assert.equal(policy.rejected(),true);
});
test('only numeric revision tuples are accepted',()=>{
    assert.ok(validWaVersion(revision));
    for(const v of [null,[],[2,3000,'123'],[2,3000,-1],[2,3000,Infinity],[2,3000,2**32],[2,0,1],[3,3000,1]])assert.equal(validWaVersion(v),false);
});
