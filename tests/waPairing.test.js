import test from 'node:test';
import assert from 'node:assert/strict';
import { createPairing, discardUnfinishedPairing, normalizePairingPhone } from '../core/waPairing.js';

test('phone accepts usual formats and rejects invalid values', () => {
    assert.equal(normalizePairingPhone('+57 300-123-4567'), '573001234567');
    for (const bad of [undefined, '', '03001234567', '123', 'abc573001234567']) {
        assert.equal(normalizePairingPhone(bad), null);
    }
});
test('only unfinished pairings are discarded; linked sessions stay intact', () => {
    const pending = { me: { id: 'x' }, pairingCode: 'ABCD1234', registered: true };
    assert.equal(discardUnfinishedPairing(pending), true);
    assert.deepEqual(pending, { registered: false });
    const qrSession = { me: { id: 'x' }, account: {}, registered: false };
    assert.equal(discardUnfinishedPairing(qrSession), false);
    assert.ok(qrSession.me);
});
test('one code per socket, bounded per process, reset on connection', async () => {
    const pairing = createPairing({ phone: '573001234567', maxRequests: 2 });
    const sock = () => ({ requestPairingCode: async () => 'ABCD1234' });
    const first = sock();
    assert.equal(await pairing.request(first), 'ABCD1234');
    assert.equal(await pairing.request(first), null);
    await pairing.request(sock());
    assert.equal(pairing.exhausted(), true);
    assert.equal(await pairing.request(sock()), null);
    pairing.connected();
    assert.equal(pairing.exhausted(), false);
});
