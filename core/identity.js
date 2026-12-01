// Preserve transport JIDs; use alternate identities only for trusted message-key metadata.
export function userJid(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d+)(?::\d+)?@(s\.whatsapp\.net|lid)$/.exec(value);
    return match ? match[1] + '@' + match[2] : null;
}
export function senderJids(key = {}) {
    if (key.fromMe) return [];
    const group = typeof key.remoteJid === 'string' && key.remoteJid.endsWith('@g.us');
    const values = group ? [key.participant, key.participantAlt] : [key.remoteJid, key.remoteJidAlt];
    return [...new Set(values.map(userJid).filter(Boolean))];
}
export function senderIdentity(key) {
    const ids = senderJids(key);
    return ids.find(id => id.endsWith('@lid')) || ids[0] || null;
}
export function isOwner(key, owner) {
    const id = userJid(owner);
    return Boolean(id && senderJids(key).includes(id));
}
export function messageKeys(key) {
    if (!key?.id || !key.remoteJid) return [];
    const direct = userJid(key.remoteJid);
    const jids = direct ? [direct,userJid(key.remoteJidAlt)].filter(Boolean) : [key.remoteJid];
    return [...new Set(jids)].map(jid => jid + ':' + key.id);
}

// Accept an international phone number (with optional +), or an explicit PN/LID JID.
// Never infer a phone number by comparing the numeric part of a LID.
export function configuredOwner(value) {
    if(typeof value!=='string')return null;
    const clean=value.trim();
    if(/^\+?[1-9]\d{6,14}$/.test(clean))return clean.replace(/^\+/,'')+'@s.whatsapp.net';
    return userJid(clean);
}
export async function authorizeStatsOwner(key, owner, lidMapping) {
    const id=configuredOwner(owner);
    if(!id)return false;
    const senders=senderJids(key);
    if(senders.includes(id))return true;
    // The verified sender PN, if present, is authoritative. Use only the local
    // Baileys reverse mapping for a LID-only sender, not a network lookup.
    if(!id.endsWith('@s.whatsapp.net')||senders.some(j=>j.endsWith('@s.whatsapp.net')))return false;
    if(typeof lidMapping?.getPNForLID!=='function')return false;
    for(const lid of senders.filter(j=>j.endsWith('@lid'))){
        try {
            if(userJid(await lidMapping.getPNForLID(lid))===id)return true;
        }catch{
            // Missing/failed mapping must never grant access.
        }
    }
    return false;
}
