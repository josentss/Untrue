import { makeWASocket, makeCacheableSignalKeyStore, DisconnectReason, BufferJSON, initAuthCreds, proto, fetchLatestWaWebVersion } from 'baileys';
import QRCode from 'qrcode-terminal';
import Pino from 'pino';
import NodeCache from 'node-cache';
import { openAuthStore } from './core/authStore.js';
import { createProtocolLogger } from './core/protocolLogger.js';
import { messageKeys } from './core/identity.js';
import { authDir, maxJobs } from './core/config.js';
import { normalizedMessage, commandOf, RecentKeys } from './core/messages.js';
import { JobQueue } from './core/queue.js';
import { tempManager, processSnapshot } from './core/process.js';
import { createResourceSampler } from './core/runtimeResources.js';
import { eventAge, historyPolicy } from './core/messageTiming.js';
import { stickerAudioCache } from './core/stickerAudioCache.js';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createVersionRecovery } from './core/waVersionRecovery.js';
import { createSessionRecovery, disconnectCategory } from './core/waSessionRecovery.js';
import { installStatusAck, createReceiveHealth } from './core/waReceiveHealth.js';
import { createWaVersionStore } from './core/waVersionStore.js';
import { finishWaShutdown } from './core/waShutdown.js';
import { createPairing, discardUnfinishedPairing, isLinked, normalizePairingPhone } from './core/waPairing.js';

const logger = Pino({ level: process.env.LOG_LEVEL || 'info', redact: ['key.remoteJid', 'key.participant', 'msgAttrs.from', 'msgAttrs.participant', 'qr'] });
const versionRecovery = createVersionRecovery({fetchVersion:fetchLatestWaWebVersion,logger,store:createWaVersionStore(authDir)});
const sessionRecovery = createSessionRecovery();
const receiveHealth = createReceiveHealth();
const pairingPhone = normalizePairingPhone(process.env.PAIRING_PHONE);
if (process.env.PAIRING_PHONE && !pairingPhone) logger.warn('PAIRING_PHONE no es válido (código de país + número); se usará QR');
const pairing = createPairing({ phone: pairingPhone });
let syncTimer;
const protocolLogger = createProtocolLogger(logger, {level:process.env.BAILEYS_LOG_LEVEL || 'warn'});
const lag = monitorEventLoopDelay({ resolution: 20 }); lag.enable();
const summaryTimer = setInterval(() => { protocolLogger.flush(); const maxMs = Math.round(lag.max / 1e6); if (maxMs > 500) logger.warn({maxMs,p99Ms:Math.round(lag.percentile(99)/1e6)}, 'Demora del event loop'); lag.reset(); }, 60000); summaryTimer.unref();
const seen = new RecentKeys();
const retryCache = new NodeCache({ stdTTL: 600, maxKeys: 10000, useClones: false, checkperiod: 60 });
const sentCache = new NodeCache({ stdTTL: 600, maxKeys: 1000, useClones: false, checkperiod: 60 });
const jobs = new JobQueue(maxJobs);
const lightJobs = new JobQueue(4,12,30000);
const sampleResources=createResourceSampler();
let resourceBusy=false;
const resourceTimer=setInterval(async()=>{
    if(resourceBusy||stopping)return;
    resourceBusy=true;
    try{
        const sample={...sampleResources(),...processSnapshot(),media:jobs.snapshot(),light:lightJobs.snapshot(),temp:tempManager.snapshot()};
        logger.info(sample,'Resumen de recursos de Untrue (proceso Node)');
        await tempManager.sweep();
        const disk=await tempManager.disk().catch(()=>null);
        if(disk)logger[disk.freeMiB<512?'warn':'info'](disk,'Espacio del sistema de archivos temporal');
    }catch{logger.warn('No se pudo obtener resumen de recursos');}
    finally{resourceBusy=false;}
},300000);resourceTimer.unref();
const lightweight = new Set(['ping', 'menu', 'help', 'info', 'stats', 'bcv', 'usdt', 'ia']);
let socket, timer, connecting = false, stopping = false, attempts = 0, status = 'starting';
let pendingCredentials = Promise.resolve();
let generation = 0;
let currentAuth;
let authFailed = false;
export const connectionStatus = () => status;
function retry(immediate = false, delayOverride) {
    if (stopping || timer) return;
    const delay = delayOverride ?? (immediate ? 1000 : Math.min(60000, 2000 * 2 ** Math.min(attempts++, 5)) + Math.floor(Math.random() * 500));
    timer = setTimeout(() => { timer = undefined; void connectToWhatsApp(); }, delay);
}
function cacheMessage(message) {
    if (!message?.message) return;
    for (const key of messageKeys(message.key)) {
        if (sentCache.getStats().keys >= 1000 && !sentCache.has(key)) break;
        sentCache.set(key, message.message);
    }
}
export async function connectToWhatsApp() {
    if (stopping || connecting || socket || authFailed) return;
    connecting = true;
    status = 'connecting';
    const epoch = ++generation;
    try {
        await pendingCredentials;
        await currentAuth?.flush();
        const auth = await openAuthStore(authDir, {codec:BufferJSON, initCreds:initAuthCreds, decodeAppStateKey:v=>proto.Message.AppStateSyncKeyData.fromObject(v)});
        currentAuth = auth;
        const { state, saveCreds } = auth;
        if (stopping || epoch !== generation) return;
        if (discardUnfinishedPairing(state.creds)) {
            await saveCreds();
            logger.info('Vinculación anterior incompleta descartada');
        }
        const version = await versionRecovery.resolve();
        if (stopping || epoch !== generation || authFailed) return;
        const sock = makeWASocket({
            ...(version ? {version} : {}),
            auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, protocolLogger) },
            logger:protocolLogger, markOnlineOnConnect: false, syncFullHistory: false,
            shouldSyncHistoryMessage: historyPolicy(state.creds, proto.HistorySync.HistorySyncType),
            connectTimeoutMs: 30000, defaultQueryTimeoutMs: 20000, maxMsgRetryCount: 3, msgRetryCounterCache: retryCache,
            getMessage: async key => messageKeys(key).map(k=>sentCache.get(k)).find(Boolean)
        });
        socket = sock;
        receiveHealth.resetSocket();
        installStatusAck(sock,logger);
        let socketOpen=false, firstIncoming=false;
        const originalSend = sock.sendMessage.bind(sock);
        sock.sendMessage = async (...args) => { const result = await originalSend(...args); cacheMessage(result); stickerAudioCache.remember(result); return result; };
        sock.ev.on('creds.update', () => {
            pendingCredentials = pendingCredentials.then(() => saveCreds()).catch(() => {
                authFailed = true; status = 'requires_attention'; logger.error('No se pudieron guardar las credenciales; conexión detenida');
                if (socket === sock) { socket = undefined; jobs.cancelPending(epoch); lightJobs.cancelPending(epoch); void Promise.resolve().then(()=>sock.end(undefined)).catch(()=>logger.warn('No se pudo cerrar socket tras fallo de credenciales')); }
            });
        });
        sock.ev.on('connection.update', update => {
            if (epoch !== generation || stopping || authFailed || socket !== sock) return;
            const { connection, qr, lastDisconnect } = update;
            if (qr && pairing.enabled && !isLinked(state.creds)) {
                status = 'awaiting_pairing_code';
                pairing.request(sock).then(code => {
                    if (!code || socket !== sock || stopping) return;
                    const shown = code.slice(0, 4) + '-' + code.slice(4);
                    logger.info('Código de vinculación: ' + shown + ' (WhatsApp > Dispositivos vinculados > Vincular con número de teléfono)');
                }).catch(error => {
                    if (socket !== sock || stopping) return;
                    logger.warn({ code: error?.output?.statusCode }, 'No se pudo solicitar el código de vinculación');
                    void Promise.resolve(sock.end(undefined)).catch(() => {});
                });
            } else if (qr) {
                status = 'awaiting_qr';
                logger.info('Escanea el QR desde Dispositivos vinculados');
                QRCode.generate(qr, { small: true });
            }
            if (connection === 'open') {
                attempts = 0; pairing.connected(); versionRecovery.connected(); sessionRecovery.connected(); socketOpen = true;
                logger.info('WhatsApp: conexión abierta; comprobando notificaciones pendientes');
            }
            if(connection !== 'close') {
                const phase=receiveHealth.update(update);
                if(phase==='ready'){
                    clearTimeout(syncTimer);syncTimer=undefined;
                    if(status!=='connected'){
                        logger.info('WhatsApp conectado; notificaciones pendientes recibidas');
                        versionRecovery.confirmed(version);
                    }
                    status='connected';
                }else if(phase==='synchronizing'&&connection==='open'){
                    status='synchronizing';
                    clearTimeout(syncTimer);
                    syncTimer=setTimeout(()=>{
                        syncTimer=undefined;
                        if(stopping||authFailed||socket!==sock||epoch!==generation)return;
                        const action=receiveHealth.timeout();
                        if(action==='retry'){
                            logger.warn('Sincronización pendiente tras 120 s; se reconectará con la sesión existente');
                            void Promise.resolve(sock.end(undefined)).catch(()=>logger.warn('No se pudo cerrar la conexión bloqueada'));
                        }else if(action==='attention'){
                            logger.warn('Sincronización pendiente: recuperación agotada; revisar recepción de mensajes');
                        }
                    },120000);
                    syncTimer.unref();
                }
            }
            if (connection === 'close') {
                clearTimeout(syncTimer); syncTimer=undefined; socketOpen=false;
                socket = undefined;
                jobs.cancelPending(epoch); lightJobs.cancelPending(epoch);
                const error = lastDisconnect?.error;
                const code = error?.output?.statusCode;
                if (pairing.enabled && !isLinked(state.creds)) {
                    if (pairing.exhausted()) {
                        status = 'requires_attention';
                        logger.warn({ code }, 'Códigos de vinculación agotados; revisa PAIRING_PHONE y reinicia el servicio');
                        return;
                    }
                    // A rejected or expired code is not a logout: ask for a new one.
                    if (code === DisconnectReason.loggedOut) {
                        status = 'disconnected'; retry(false, 30000); return;
                    }
                }
                const recovery = sessionRecovery.closed(code);
                if (code === DisconnectReason.badSession && recovery) {
                    const diagnostic = {code, category:disconnectCategory(error), attempt:recovery.attempt, connectedMs:recovery.connectedMs};
                    if (!recovery.retry) {
                        status = 'requires_attention';
                        logger.warn(diagnostic, 'Error 500 persistente; recuperación agotada. Sesión conservada; revisar vinculación.');
                        return;
                    }
                    status = 'disconnected';
                    logger.warn({...diagnostic,retryInMs:recovery.delay}, 'Error 500: se intentará reconectar con la sesión existente');
                    retry(false,recovery.delay); return;
                }
                if (code === 405) {
                    if (!versionRecovery.rejected()) {
                        status = 'requires_attention';
                        logger.warn({code}, 'Rechazo 405 persistente; revisar compatibilidad de WhatsApp Web antes de reiniciar. Sesión conservada.');
                        return;
                    }
                    status = 'disconnected';
                    logger.warn({code}, 'Rechazo 405: se consultará la revisión vigente de WhatsApp Web');
                    retry(); return;
                }
                if ([DisconnectReason.loggedOut, DisconnectReason.connectionReplaced, DisconnectReason.forbidden, DisconnectReason.multideviceMismatch].includes(code) && code !== undefined) {
                    status = 'requires_attention'; logger.warn({ code }, 'Sesión cerrada: revisar vinculación. No se borrará automáticamente.'); return;
                }
                status = 'disconnected'; logger.warn({ code }, 'WhatsApp desconectado');
                retry(code === DisconnectReason.restartRequired);
            }
        });
        sock.ev.on('messages.upsert', ({ messages, type, requestId }) => {
            if (epoch !== generation || stopping || socket !== sock) return;
            for (const raw of messages || []) {
                if (raw.key?.fromMe) cacheMessage(raw);
                if (type === 'notify' && !requestId) stickerAudioCache.remember(raw);
                if (type !== 'notify' || requestId || !socketOpen || !['connected','synchronizing'].includes(status)) continue;
                if(!firstIncoming&&!raw.key?.fromMe&&raw.message){firstIncoming=true;logger.info('Primer mensaje entrante recibido después de conectar');}
                const m = normalizedMessage(raw);
                const command = commandOf(m);
                if (!command) continue;
                const keys = messageKeys(m.key);
                if (!keys.length || keys.map(k=>seen.seen(k)).some(Boolean)) continue;
                const receivedAt = Date.now();
                const incomingAgeMs = eventAge(raw.messageTimestamp, receivedAt);
                logger.info({command:command.name, incomingAgeMs}, 'Comando recibido');
                const execute = async () => {
                    if (stopping || socket !== sock || !socketOpen || !['connected','synchronizing'].includes(status)) return;
                    const started = Date.now();
                    const { handleCommand } = await import('./commands/commandHandler.js');
                    await handleCommand(sock, m, command.name, command.args);
                    logger.info({ command: command.name, ms: Date.now() - started, queueMs:started-receivedAt, incomingAgeMs, ...(incomingAgeMs === null ? {} : {estimatedTotalMs:incomingAgeMs+Date.now()-receivedAt}) }, 'Comando procesado');
                };
                const task = (lightweight.has(command.name)?lightJobs:jobs).run(execute,{scope:epoch});
                task.catch(async error => {
                    if(error?.code==='QUEUE_CANCELLED')return;
                    const busy=error?.code==='QUEUE_BUSY',expired=error?.code==='QUEUE_EXPIRED';
                    logger.warn({command:command.name,type:busy?'queue_busy':expired?'queue_expired':error?.name},'Comando fallido');
                    if (socket === sock && socketOpen && ['connected','synchronizing'].includes(status)) {
                        await sock.sendMessage(m.key.remoteJid, { text: busy?'El bot está ocupado. Intenta nuevamente.':expired?'La espera fue demasiado larga. Intenta nuevamente.':'No se pudo procesar el comando. Intenta nuevamente.' }, { quoted: m }).catch(() => {});
                    }
                });
            }
        });
    } catch (error) {
        if (error?.code === 'AUTH_CORRUPT') { authFailed = true; status = 'requires_attention'; logger.error('Credenciales inválidas; se conservan intactas'); return; }
        status = 'disconnected'; logger.error({ type: error?.name }, 'Error iniciando WhatsApp'); retry();
    } finally { connecting = false; }
}
export async function stopBot() {
    stopping = true; generation++; status = 'stopping'; clearTimeout(timer); clearTimeout(syncTimer); clearInterval(resourceTimer);
    jobs.close(); lightJobs.close();
    const current = socket; socket = undefined;
    try{
        await finishWaShutdown({
            socket:current,
            flushCredentials:async()=>{await pendingCredentials;await currentAuth?.flush();},
            flushVersion:()=>versionRecovery.flush()
        });
    }finally{
        clearInterval(summaryTimer); lag.disable(); protocolLogger.flush();
        sentCache.close(); retryCache.close();
    }
}
