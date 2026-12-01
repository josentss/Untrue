import test from 'node:test';
import assert from 'node:assert/strict';
import { configuredOwner, authorizeStatsOwner } from '../core/identity.js';
import { statsCommand } from '../commands/stats.js';

const phone='15550100123';
const pn=phone+'@s.whatsapp.net';
const lid='777000@lid';
const direct={remoteJid:lid};
const group={remoteJid:'123@g.us',participant:lid};
const mapping={async getPNForLID(jid){return jid===lid?phone+':0@s.whatsapp.net':null;}};

test('owner variable accepts phone, plus, PN and explicit LID',()=>{
    for(const value of [phone,'+'+phone,' '+phone+' ',pn])assert.equal(configuredOwner(value),pn);
    assert.equal(configuredOwner(lid),lid);
    for(const value of [undefined,'','*','123@g.us','+1 555 010 0123','abc'])assert.equal(configuredOwner(value),null);
});
test('authorizes direct and group sender PN or trusted alternate PN',async()=>{
    for(const key of [{remoteJid:pn},{...direct,remoteJidAlt:pn},{...group,participantAlt:pn}]){
        assert.equal(await authorizeStatsOwner(key,phone),true);
    }
    assert.equal(await authorizeStatsOwner(group,lid),true);
});
test('LID-only sender resolves via Baileys local reverse mapping',async()=>{
    assert.equal(await authorizeStatsOwner(direct,phone,mapping),true);
    assert.equal(await authorizeStatsOwner(group,'+'+phone,mapping),true);
    assert.equal(await authorizeStatsOwner({remoteJid:'999@lid'},phone,mapping),false);
});
test('denies missing, conflicting or failed identity; no numeric LID guessing',async()=>{
    const never={async getPNForLID(){assert.fail('must not use mapping');}};
    assert.equal(await authorizeStatsOwner({...direct,fromMe:true},phone,never),false);
    assert.equal(await authorizeStatsOwner({...group,remoteJidAlt:pn},phone),false);
    assert.equal(await authorizeStatsOwner({...group,participantAlt:'999@s.whatsapp.net'},phone,never),false);
    assert.equal(await authorizeStatsOwner({remoteJid:phone+'@lid'},phone),false);
    assert.equal(await authorizeStatsOwner(direct,undefined,mapping),false);
    assert.equal(await authorizeStatsOwner(direct,phone,{async getPNForLID(){throw Error('fixture');}}),false);
    assert.equal(await authorizeStatsOwner({remoteJid:'status@broadcast'},phone,mapping),false);
});
test('stats and reset enforce owner authorization without exposing configured identity',async()=>{
    const old=process.env.BOT_OWNER_JID;
    const sent=[];
    const sock={signalRepository:{lidMapping:mapping},async sendMessage(_jid,body){sent.push(body.text);}};
    try{
        process.env.BOT_OWNER_JID=phone;
        await statsCommand(sock,{key:direct},[]);
        assert.match(sent.at(-1),/Estadísticas/);
        await statsCommand(sock,{key:{remoteJid:'999@lid'}},['reset']);
        assert.match(sent.at(-1),/solo está disponible para el creador/);
        await statsCommand(sock,{key:group},['reset']);
        assert.match(sent.at(-1),/Estadísticas reiniciadas/);
        delete process.env.BOT_OWNER_JID;
        await statsCommand(sock,{key:direct},[]);
        assert.match(sent.at(-1),/solo está disponible para el creador/);
        assert.equal(sent.some(t=>t.includes(phone)),false);
    }finally{if(old===undefined)delete process.env.BOT_OWNER_JID;else process.env.BOT_OWNER_JID=old;}
});
