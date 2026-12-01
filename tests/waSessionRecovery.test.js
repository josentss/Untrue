import test from 'node:test';
import assert from 'node:assert/strict';
import {createSessionRecovery,disconnectCategory} from '../core/waSessionRecovery.js';
test('500 retries with bounded delays, even after short open events',()=>{
    let time=0;const p=createSessionRecovery({now:()=>time});
    for(const [i,delay] of [5000,15000,30000].entries()){
        p.connected();time+=1000;
        assert.deepEqual(p.closed(500),{retry:true,attempt:i+1,delay,connectedMs:1000});
        time+=delay;
    }
    p.connected();time+=1000;
    assert.deepEqual(p.closed(500),{retry:false,attempt:3,connectedMs:1000});
});
test('stable connection resets budget for subsequent independent failure',()=>{
    let time=0;const p=createSessionRecovery({now:()=>time});
    p.closed(500);p.closed(500);p.closed(500);
    p.connected();time+=300000;
    assert.deepEqual(p.closed(500),{retry:true,attempt:1,delay:5000,connectedMs:300000});
});
test('other disconnect codes are not handled by 500 recovery',()=>{
    const p=createSessionRecovery({now:()=>0});
    for(const code of [401,403,405,408,411,428,440,503,515,undefined])assert.equal(p.closed(code),null);
    assert.deepEqual(p.closed(500),{retry:true,attempt:1,delay:5000,connectedMs:null});
});
test('diagnostics only emit fixed categories, never raw payloads or identifiers',()=>{
    assert.equal(disconnectCategory({message:'Stream Errored (ack)'}),'stream_ack');
    assert.equal(disconnectCategory({message:'Stream Errored (private@example.test)'}),'stream_error');
    assert.equal(disconnectCategory({message:'Connection Failure'}),'connection_failure');
    assert.equal(disconnectCategory({message:'WebSocket Error (private@example.test)'}),'websocket_error');
    assert.equal(disconnectCategory({message:'private@example.test',data:{key:'secret'}}),'unknown');
    assert.equal(disconnectCategory(undefined),'unknown');
});
