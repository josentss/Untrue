import { spawn } from 'node:child_process';
import { authDir, tempDir } from './config.js';
import { createTempManager } from './tempManager.js';

export const tempManager=createTempManager({root:tempDir,auth:authDir,warn:message=>console.warn(message)});
let running=0;
export const processSnapshot=()=>({activeChildren:running});

export async function withTemp(fn) {
    return tempManager.withTemp(fn);
}
export function run(file, args, { timeout = 90000, maxOutput = 1024 * 1024, signal, env, processGroup = false, diagnostics = false } = {}) {
    if(signal?.aborted)return Promise.reject(signal.reason instanceof Error?signal.reason:new Error('Proceso cancelado'));
    return new Promise((resolve, reject) => {
        const group=processGroup&&process.platform!=='win32';
        const child = spawn(file, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], ...(env?{env}:{}), detached:group });
        running++;
        function kill(sig){try{if(group&&child.pid)process.kill(-child.pid,sig);else child.kill(sig);}catch(e){if(e.code!=='ESRCH')throw e;}}
        const out=[],err=[];
        let bytes=0,reason,killTimer,cleaned=false;
        function stop(error) {
            if (reason) return;
            reason = error;
            kill('SIGTERM');
            killTimer = setTimeout(() => kill('SIGKILL'), 3000);
        }
        const timer = setTimeout(() => stop(new Error('Tiempo de procesamiento agotado')), timeout);
        const abort=()=>stop(signal.reason instanceof Error?signal.reason:new Error('Proceso cancelado'));
        if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
        function cleanup(){if(cleaned)return;cleaned=true;running--;clearTimeout(timer);clearTimeout(killTimer);signal?.removeEventListener('abort',abort);}
        function collect(type, data) {
            if (reason) return;
            bytes+=data.length;
            if(bytes>maxOutput){stop(new Error('Salida del proceso demasiado grande'));return;}
            (type==='stdout'?out:err).push(data);
        }
        child.stdout.on('data', d => collect('stdout', d));
        child.stderr.on('data', d => collect('stderr', d));
        child.once('error', e => { cleanup(); reject(e); });
        child.once('close', code => {
            cleanup();
            if (reason) reject(reason);
            else if (code !== 0) {const error=new Error('Proceso fallido (' + code + ')');if(diagnostics)error.diagnostic=Buffer.concat(err).toString('utf8').slice(-8192);reject(error);}
            else resolve({stdout:Buffer.concat(out).toString('utf8'),stderr:Buffer.concat(err).toString('utf8')});
        });
    });
}
