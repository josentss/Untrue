import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {installStatusAck,createReceiveHealth} from '../core/waReceiveHealth.js';
test('status transport handler confirms live and offline events without emitting messages',async()=>{
    const ws=new EventEmitter(),acks=[],logs=[];
    const sock={ws,async sendMessageAck(node){acks.push(node);}};
    const logger={info:m=>logs.push(m),warn:m=>logs.push(m)};
    assert.equal(installStatusAck(sock,logger),true);
    assert.equal(installStatusAck(sock,logger),false);
    const node={tag:'status',attrs:{id:'fixture',from:'fixture@s.whatsapp.net',offline:'true'}};
    ws.emit('CB:status',node);
    ws.emit('CB:status',{...node,attrs:{id:'live',from:'fixture@s.whatsapp.net'}});
    ws.emit('CB:status',{tag:'message',attrs:node.attrs});
    ws.emit('CB:status',{tag:'status',attrs:{}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(acks.length,2);
    assert.equal(acks[0],node);
    assert.equal(logs.length,1);
    assert.ok(!logs.join(' ').includes('fixture'));
});
test('ack rejection is contained and diagnostics contain no payload',async()=>{
    const ws=new EventEmitter(),logs=[];
    installStatusAck({ws,async sendMessageAck(){throw Error('private');}},{info(){},warn:m=>logs.push(m)});
    ws.emit('CB:status',{tag:'status',attrs:{id:'fixture',from:'fixture@s.whatsapp.net'}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(logs.length,1);assert.ok(!logs[0].includes('private'));
});
test('ready needs open and pending notification completion in either order',()=>{
    const p=createReceiveHealth();
    assert.equal(p.update({connection:'open'}),'synchronizing');
    assert.equal(p.update({receivedPendingNotifications:true}),'ready');
    assert.equal(p.timeout(),'ignore');
    p.resetSocket();assert.equal(p.update({receivedPendingNotifications:true}),'waiting');
    assert.equal(p.update({connection:'open'}),'ready');
});
test('sync recovery bounded across incomplete sockets, resets after readiness',()=>{
    const p=createReceiveHealth();
    for(const expected of ['retry','retry','attention']){
        p.resetSocket();p.update({connection:'open'});assert.equal(p.timeout(),expected);
    }
    p.update({receivedPendingNotifications:true});p.resetSocket();p.update({connection:'open'});
    assert.equal(p.timeout(),'retry');
});
