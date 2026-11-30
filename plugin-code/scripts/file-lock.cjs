'use strict';
// Cross-process mutex for short local metadata updates. The filesystem's
// exclusive directory creation is the claim; neither EPERM nor mtime alone
// grants permission to steal another process's lock.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const sleeper=new Int32Array(new SharedArrayBuffer(4));
const pause=(ms=12)=>Atomics.wait(sleeper,0,0,ms);
const ACTIVE_OWNER='owner.json';
function status(name){
 let stat;
 try{stat=fs.lstatSync(name);}
 catch(error){
  if(error.code==='ENOENT')return {present:false};
  if(process.platform==='win32'&&error.code==='EPERM')return {uncertain:true};
  throw error;
 }
 if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Nexo: caminho de bloqueio inseguro');
 let owner=null;
 try{
  const p=path.join(name,ACTIVE_OWNER);
  const current=fs.lstatSync(p);
  if(!current.isFile()||current.isSymbolicLink())throw Error('Nexo: proprietário do bloqueio inseguro');
  try{owner=JSON.parse(fs.readFileSync(p,'utf8'));}
  catch(error){
   // Contenders may see a file while its owner is writing JSON.
   // Incomplete/unknown ownership is never a license to reclaim it.
   if(error instanceof SyntaxError||['ENOENT','EPERM','EBUSY'].includes(error.code))owner=null;
   else throw error;
  }
 }catch(error){
  if(!['ENOENT','EPERM','EBUSY'].includes(error.code))throw error;
 }
 return {present:true,stat,owner};
}
function dead(pid){
 if(!Number.isSafeInteger(pid)||pid<=0||pid===process.pid)return false;
 try{process.kill(pid,0);return false;}
 catch(error){return error.code==='ESRCH';} // EPERM means unknown/alive; never steal.
}
function reclaim(name,old,staleMs){
 const owner=old.owner;
 // Timestamp metadata of Windows directories can be unsuitable as a lease.
 // Require a *recorded* owner, an expired age, and proof that the PID is gone.
 if(!owner||typeof owner.token!=='string'||!Number.isSafeInteger(owner.pid)||
  !Number.isSafeInteger(owner.since)||Date.now()-owner.since<Math.max(staleMs,120000)||!dead(owner.pid))return false;
 const guard=name+'.reclaim';
 try{fs.mkdirSync(guard,{mode:0o700});}
 catch(error){if(['EEXIST','EPERM','EBUSY'].includes(error.code))return false;throw error;}
 try{
  const now=status(name);
  if(!now.present||now.owner?.token!==owner.token||!dead(now.owner.pid))return false;
  const away=name+'.stale-'+process.pid+'-'+crypto.randomBytes(5).toString('hex');
  try{fs.renameSync(name,away);}catch(error){if(['ENOENT','EPERM','EACCES','EBUSY'].includes(error.code))return false;throw error;}
  try{fs.rmSync(away,{recursive:true,force:true,maxRetries:3,retryDelay:20});}catch{}
  return true;
 }finally{try{fs.rmdirSync(guard);}catch{}}
}
function kind(name){const base=path.basename(name);return base==='raw.lock'?'raw':base==='stats.lock'?'stats':base==='events.lock'?'events':base.endsWith('.lock')?'state':'other';}
function locked(name,callback,{waitMs=5000,staleMs=30000}={}){
 const started=Date.now();
 const token=crypto.randomBytes(16).toString('hex');
 let permissionSince=null, lastInspection=0, attempts=0;
 for(;;){
  try{
   fs.mkdirSync(name,{mode:0o700});
   // A freshly created lock without an owner is NEVER eligible for takeover.
   // If this write fails, relinquish our uninitialized claim.
   try{fs.writeFileSync(path.join(name,ACTIVE_OWNER),JSON.stringify({pid:process.pid,since:Date.now(),token}),{flag:'wx',mode:0o600});}
   catch(error){try{fs.rmdirSync(name);}catch{}throw error;}
   break;
  }catch(error){
   if(!['EEXIST','EPERM'].includes(error.code))throw error;
   // A heavy Windows contender must NOT repeatedly open owner.json: those
   // readers can prevent the owner from renaming the lock to release it.
   // Inspect immediately (unsafe path / abandoned PID), then at most every
   // 300 ms. mkdir remains the only way to acquire ownership.
   const now=Date.now();
   if(!lastInspection || now-lastInspection>=300){
    lastInspection=now;
    const existing=status(name);
    if(existing.present){
     permissionSince=null;
     if(reclaim(name,existing,staleMs))continue;
    }else if(error.code==='EPERM'){
     if(process.platform!=='win32')throw error;
     // An unexplained EPERM never gives us permission to enter the lock.
     try{fs.accessSync(path.dirname(name),fs.constants.W_OK);}catch{throw error;}
     if(permissionSince===null)permissionSince=now;
     if(now-permissionSince>750)throw error;
    }
   }
   if(now-started>waitMs){const e=Error('Nexo: timeout ao obter bloqueio de metadados ('+kind(name)+')');e.code='NEXO_LOCK_TIMEOUT';throw e;}
   // Jitter avoids scheduling hundreds of Windows processes in lockstep.
   // Bounded wait avoids a CPU-intensive lock probe storm.
   attempts++;
   pause(Math.min(42,8+Math.floor(attempts/5)*3)+(process.pid%11));
  }
 }
 try{return callback();}
 finally{
  // Release only the directory *we* own. Rename moves the old lock out
  // of the canonical name atomically, so cleanup cannot delete a new owner.
  const current=status(name);
  if(current.present&&current.owner?.token===token){
   const away=name+'.released-'+process.pid+'-'+token.slice(0,10);
   let released=false;
   for(let tries=0;tries<65&&!released;tries++){
    try{fs.renameSync(name,away);released=true;}
    catch(error){
     // Windows can temporarily hold a directory open while another
     // process observes the owner file. Never release someone else's lock.
     if(!['EPERM','EACCES','EBUSY'].includes(error.code))throw error;
     if(tries<64)pause(16);
    }
   }
   if(released){try{fs.rmSync(away,{recursive:true,force:true,maxRetries:3,retryDelay:20});}catch{/* release already complete */}}
  }
 }
}
// Windows: renomear sobre um arquivo que outro processo mantém aberto falha
// transitoriamente com EPERM/EACCES/EBUSY (violação de compartilhamento).
// Essa era a causa das atualizações perdidas "22/24": o erro era engolido.
// Repetimos por tempo limitado; esgotado o prazo, o erro é propagado.
const TRANSIENT=new Set(['EPERM','EACCES','EBUSY']);
function renameRetry(from,to,{totalMs=2000}={}){
 const started=Date.now();let attempt=0;
 for(;;){
  try{fs.renameSync(from,to);return;}
  catch(error){
   if(!TRANSIENT.has(error.code)||Date.now()-started>totalMs)throw error;
   attempt++;pause(Math.min(40,4+attempt*2)+(process.pid%7));
  }
 }
}
function readRetry(file,{totalMs=1000}={}){
 const started=Date.now();let attempt=0;
 for(;;){
  try{return fs.readFileSync(file,'utf8');}
  catch(error){
   if(!TRANSIENT.has(error.code)||Date.now()-started>totalMs)throw error;
   attempt++;pause(Math.min(30,4+attempt*2));
  }
 }
}
// Escrita atômica (temporário + rename com retentativa). Nunca deixa JSON parcial.
function writeAtomic(file,text){
 const tmp=file+'.'+process.pid+'.'+crypto.randomBytes(4).toString('hex')+'.tmp';
 try{fs.writeFileSync(tmp,text,{mode:0o600});renameRetry(tmp,file);}
 finally{try{fs.rmSync(tmp,{force:true});}catch{}}
}
module.exports={locked,renameRetry,readRetry,writeAtomic,TRANSIENT};
