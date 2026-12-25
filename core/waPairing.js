// Linking by phone number (8-character code) as an alternative to QR.
// Without PAIRING_PHONE the bot keeps using QR.

export function normalizePairingPhone(value) {
    const raw = String(value ?? '').trim();
    if (!raw || !/^\+?[\d\s()-]+$/.test(raw)) return null;
    const digits = raw.replace(/\D/g, '');
    // International format: country code first, never a leading zero.
    return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

// `account` only exists once WhatsApp confirms the link (QR or code).
// `registered` is not reliable: QR sessions keep it false.
export const isLinked = creds => Boolean(creds?.account);

// requestPairingCode saves `me` before the phone accepts the code. Left in
// the volume, Baileys would try to log in with it and receive a 401.
export function discardUnfinishedPairing(creds) {
    if (isLinked(creds) || !creds?.me) return false;
    delete creds.me;
    delete creds.pairingCode;
    creds.registered = false;
    return true;
}

export function createPairing({ phone, maxRequests = 5 } = {}) {
    let requests = 0;
    const requested = new WeakSet();
    return {
        enabled: Boolean(phone),
        exhausted: () => requests >= maxRequests,
        connected() { requests = 0; },
        // Called on every `qr` event; requests a single code per socket.
        async request(sock) {
            if (!phone || requested.has(sock) || requests >= maxRequests) return null;
            requested.add(sock);
            requests++;
            return sock.requestPairingCode(phone);
        }
    };
}
