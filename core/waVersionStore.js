import {readFile,writeFile,rename,unlink,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {validWaVersion} from './waVersionRecovery.js';

// Only a confirmed public protocol revision, never WhatsApp credentials.
// Scope to the existing auth directory and pinned Baileys release.
export function createWaVersionStore(folder,{now=Date.now,ttl=7*86400000}={}){
    const path=join(folder,'wa-web-version-rc14.json');
    return {
        async load(){
            try{
                if((await stat(path)).size>4096)return undefined;
                const saved=JSON.parse(await readFile(path,'utf8'));
                const age=now()-saved?.confirmedAt;
                if(saved?.schema!==1||!Number.isSafeInteger(saved.confirmedAt)||!Number.isFinite(age)||age<0||age>ttl||!validWaVersion(saved.version))return undefined;
                return [...saved.version];
            }catch(error){
                if(error?.code==='ENOENT'||error instanceof SyntaxError)return undefined;
                throw error;
            }
        },
        async save(version){
            if(!validWaVersion(version))throw Error('Invalid WhatsApp revision');
            const temp=path+'.'+randomUUID()+'.tmp';
            try{
                await writeFile(temp,JSON.stringify({schema:1,version:[...version],confirmedAt:now()})+'\n',{mode:0o600,flag:'wx',flush:true});
                await rename(temp,path);
            }finally{await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
        },
        async clear(){await unlink(path).catch(e=>{if(e.code!=='ENOENT')throw e;});}
    };
}
