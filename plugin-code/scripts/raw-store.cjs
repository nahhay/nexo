'use strict';
// Raw output is local and confidential. Serialize archiving and pruning across hook processes.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {locked}=require('./file-lock.cjs');
const HOME=(process.env.NEXO_HOME?path.resolve(process.env.NEXO_HOME):path.join(os.homedir(),'.nexo')),ROOT=path.join(HOME,'raw');
const ID=/^\d{13}-[a-f0-9]{10}\.txt$/;
// Originais podem conter dados do projeto: retenção mínima útil (7 dias, 40 arquivos, 20 MiB).
const MAX_FILES=40,MAX_BYTES=20*1024*1024,TTL_MS=7*86400000;
function secureRoot(){
 for(const dir of [HOME,ROOT]){
  try{const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink())throw Error('Diretório de arquivamento inseguro');}
  catch(e){
   if(e.code!=='ENOENT')throw e;
   // Another independent hook may create the directory after lstat: revalidate it.
   try{fs.mkdirSync(dir,{mode:0o700});}
   catch(err){if(err.code!=='EEXIST')throw err;const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Diretório de arquivamento inseguro');}
  }
 }
 return ROOT;
}
function pruneUnlocked({explicit=false,protectedId=null}={}){
 const entries=fs.readdirSync(ROOT).filter(f=>ID.test(f)).sort();
 const policy=path.join(HOME,'raw-policy.json');let managedSince=Date.now();
 try{managedSince=JSON.parse(fs.readFileSync(policy,'utf8')).managedSince;}catch{}
 if(!Number.isSafeInteger(managedSince))managedSince=Date.now();
 const items=[];for(const name of entries){try{const st=fs.lstatSync(path.join(ROOT,name));if(st.isFile()&&!st.isSymbolicLink())items.push({name,size:st.size,date:Number(name.slice(0,13))});}catch{}}
 let remaining=items.reduce((n,x)=>n+x.size,0),count=items.length,deleted=0;
 for(const item of items){
  if(item.name===protectedId || (!explicit && item.date<managedSince))continue;
  if(!(Date.now()-item.date>TTL_MS||count>MAX_FILES||remaining>MAX_BYTES))continue;
  try{fs.unlinkSync(path.join(ROOT,item.name));deleted++;count--;remaining-=item.size;}catch{}
 }
 return {deleted,remainingFiles:count,remainingBytes:remaining,legacyArchivesExcluded:!explicit};
}
function prune({explicit=false}={}){
 secureRoot();return locked(path.join(HOME,'raw.lock'),()=>{secureRoot();return pruneUnlocked({explicit});});
}
function storeRaw(data){
 if(typeof data!=='string'||Buffer.byteLength(data)>3*1024*1024)throw Error('Saída excede limite do arquivo recuperável');
 secureRoot();return locked(path.join(HOME,'raw.lock'),()=>{
  secureRoot();
  const policy=path.join(HOME,'raw-policy.json');
  try{fs.writeFileSync(policy,JSON.stringify({managedSince:Date.now()}),{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;}
  const name=`${Date.now()}-${crypto.randomBytes(5).toString('hex')}.txt`,file=path.join(ROOT,name);
  fs.writeFileSync(file,data,{flag:'wx',mode:0o600});
  const result=pruneUnlocked({protectedId:name});
  if(result.remainingBytes>MAX_BYTES||result.remainingFiles>MAX_FILES){
   // Legacy archives are not silently removed on upgrade. Fall back to original output.
   try{fs.unlinkSync(file);}catch{}
   throw Error('Quota de saídas brutas esgotada; execute limpeza explícita');
  }
  return file;
 });
}
// Idempotência por operação (session_id|tool_use_id): o MESMO resultado de ferramenta processado
// de novo (hook duplicado, nova tentativa, processos simultâneos) reutiliza o MESMO original, e
// `commit` (estatística) roda DENTRO do bloqueio. Se `commit` falhar, o arquivo recém-criado é
// apagado antes de outro processo poder vê-lo: nenhuma resposta cita um original inexistente.
// Ordem de bloqueios fixa (raw.lock → stats.lock); nenhum código toma stats.lock antes de raw.lock.
const keyTag=key=>crypto.createHash('sha256').update('nexo-raw\0'+key).digest('hex').slice(0,10);
function archiveOnce(data,{key,commit}={}){
 if(typeof key!=='string'||!key||key.length>512)throw Error('Chave de operação inválida');
 if(typeof data!=='string'||Buffer.byteLength(data)>3*1024*1024)throw Error('Saída excede limite do arquivo recuperável');
 secureRoot();return locked(path.join(HOME,'raw.lock'),()=>{
  secureRoot();
  const suffix='-'+keyTag(key)+'.txt';
  const existing=fs.readdirSync(ROOT).find(f=>ID.test(f)&&f.endsWith(suffix));
  if(existing){
   const file=path.join(ROOT,existing);let same=false;
   try{const st=fs.lstatSync(file);same=st.isFile()&&!st.isSymbolicLink()&&st.size===Buffer.byteLength(data)&&fs.readFileSync(file,'utf8')===data;}catch{}
   // Mesmo ID com conteúdo diferente: não cria um segundo original; o chamador entrega o original.
   if(!same){const e=Error('Conflito de idempotência no arquivo bruto');e.code='NEXO_RAW_CONFLICT';throw e;}
   return {file,created:false,result:commit?commit(file):undefined};
  }
  const policy=path.join(HOME,'raw-policy.json');
  try{fs.writeFileSync(policy,JSON.stringify({managedSince:Date.now()}),{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;}
  const name=`${Date.now()}${suffix}`,file=path.join(ROOT,name);
  fs.writeFileSync(file,data,{flag:'wx',mode:0o600});
  try{
   const pruned=pruneUnlocked({protectedId:name});
   if(pruned.remainingBytes>MAX_BYTES||pruned.remainingFiles>MAX_FILES)throw Error('Quota de saídas brutas esgotada; execute limpeza explícita');
   return {file,created:true,result:commit?commit(file):undefined};
  }catch(error){try{fs.unlinkSync(file);}catch{}throw error;}
 });
}
module.exports={ROOT,ID,secureRoot,storeRaw,archiveOnce,prune};
