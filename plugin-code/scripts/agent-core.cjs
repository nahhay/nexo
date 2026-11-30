'use strict';
// Observabilidade local do Nexo: somente metadados (nunca prompts, comandos,
// caminhos ou saídas). Projetado para muitos processos de hook simultâneos.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {locked,writeAtomic,readRetry,TRANSIENT}=require('./file-lock.cjs');
// Pasta de dados: NEXO_HOME (isolamento de testes) ou ~/.nexo.
const HOME=(process.env.NEXO_HOME?path.resolve(process.env.NEXO_HOME):path.join(os.homedir(),'.nexo'));
const ROOT=path.join(HOME,'agent');
// readCache é opt-in: devolver o mesmo Read não reduz tokens enviados ao modelo.
const DEFAULT_OPTIONS=Object.freeze({mode:'assistir',compact:true,focus:true,lsp:true,readCache:false,archive:true});
const MODES=['observar','avisar','assistir','rigoroso'];
const HEX20=/^[a-f0-9]{20}$/;

const digest=s=>crypto.createHash('sha256').update(String(s)).digest('hex').slice(0,20);
function session(event){
 if(typeof event?.sessionHash==='string'&&HEX20.test(event.sessionHash))return event.sessionHash;// já anonimizado pelo Mod
 return digest(typeof event?.session_id==='string'?event.session_id:'anonymous');
}
function ensureRoot(){fs.mkdirSync(ROOT,{recursive:true,mode:0o700});}

// Falhas internas ficam observáveis (código do erro apenas; sem mensagem/caminho,
// que podem conter dados do usuário). Nunca interrompem o Claude Code.
function reportError(component,error){
 const code=typeof error?.code==='string'&&/^[A-Z][A-Z0-9_]{1,40}$/.test(error.code)?error.code:(error instanceof SyntaxError?'JSON_INVALIDO':'ERRO');
 const name=/^[a-z_]{2,24}$/.test(component)?component:'interno';
 try{process.stderr.write(`Nexo ${name}: ${code}\n`);}catch{}
 try{
  ensureRoot();const file=path.join(ROOT,'errors.jsonl');
  try{if(fs.statSync(file).size>256*1024)fs.rmSync(file,{force:true});}catch{}
  fs.appendFileSync(file,JSON.stringify({t:Date.now(),component:name,code})+'\n',{mode:0o600});
 }catch{/* último recurso: stderr já foi escrito */}
}

function loadOptions(event){
 const hash=session(event);
 let settings;
 try{settings=JSON.parse(readRetry(path.join(ROOT,'config-'+hash+'.json')));}
 catch(error){if(error.code!=='ENOENT')reportError('config',error);return {...DEFAULT_OPTIONS};}
 if(!settings||![1,2].includes(settings.version))return {...DEFAULT_OPTIONS};
 return {mode:MODES.includes(settings.mode)?settings.mode:'assistir',
  compact:settings.compact!==false,focus:settings.focus!==false,lsp:settings.lsp!==false,
  readCache:settings.readCache===true,archive:settings.archive!==false};
}

// ---------------------------------------------------------------------------
// Estado por sessão: UM arquivo por chave. Atualizações de chaves diferentes
// nunca disputam o mesmo arquivo (sem perda por construção); a mesma chave é
// serializada por um bloqueio próprio. Renomeações usam retentativa (Windows).
// ---------------------------------------------------------------------------
function stateDir(hash){if(!HEX20.test(hash))throw Error('hash inválido');return path.join(ROOT,'state-'+hash);}
function entryFile(hash,key){if(!HEX20.test(key))throw Error('chave inválida');return path.join(stateDir(hash),key+'.json');}
function readEntry(hash,key){
 try{return JSON.parse(readRetry(entryFile(hash,key)));}
 catch(error){if(error.code==='ENOENT')return null;if(error instanceof SyntaxError){reportError('estado',error);return null;}throw error;}
}
function updateEntry(hash,key,fn){
 const dir=stateDir(hash);fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const file=entryFile(hash,key);
 return locked(path.join(dir,key+'.lock'),()=>{
  const next=fn(readEntry(hash,key));
  if(next===undefined||next===null){try{fs.rmSync(file,{force:true});}catch{}return null;}
  writeAtomic(file,JSON.stringify(next));
  return next;
 },{waitMs:4000});
}
function listEntries(hash){
 let names=[];try{names=fs.readdirSync(stateDir(hash));}catch(error){if(error.code==='ENOENT')return [];throw error;}
 const out=[];for(const name of names){const m=/^([a-f0-9]{20})\.json$/.exec(name);if(!m)continue;const v=readEntry(hash,m[1]);if(v)out.push({key:m[1],value:v});}
 return out;
}
// Limpeza limitada: remove entradas vencidas e o excedente mais antigo.
function pruneState(hash,{maxEntries=300,ttlMs=12*3600_000}={}){
 let names;try{names=fs.readdirSync(stateDir(hash));}catch{return 0;}
 const now=Date.now();let removed=0;const files=[];
 for(const name of names){
  const p=path.join(stateDir(hash),name);let st;try{st=fs.statSync(p);}catch{continue;}
  if(/\.tmp$/.test(name)&&now-st.mtimeMs>60_000){try{fs.rmSync(p,{force:true});removed++;}catch{}continue;}
  if(/^[a-f0-9]{20}\.json$/.test(name))files.push({p,m:st.mtimeMs});
 }
 files.sort((a,b)=>a.m-b.m);
 for(let i=0;i<files.length;i++){
  if(now-files[i].m>ttlMs||files.length-i>maxEntries){try{fs.rmSync(files[i].p,{force:true});removed++;}catch{}}
 }
 return removed;
}
// Sessões antigas (diretórios de estado e configurações) não crescem indefinidamente.
function pruneSessions({maxAgeMs=14*86400_000}={}){
 let names;try{names=fs.readdirSync(ROOT);}catch{return 0;}
 const now=Date.now();let removed=0;
 for(const name of names){
  if(!/^(?:state-[a-f0-9]{20}|config-[a-f0-9]{20}\.json)$/.test(name))continue;
  const p=path.join(ROOT,name);
  try{if(now-fs.statSync(p).mtimeMs>maxAgeMs){fs.rmSync(p,{recursive:true,force:true});removed++;}}catch{}
 }
 return removed;
}

// ---------------------------------------------------------------------------
// Eventos: append de UMA linha por chamada (O_APPEND; atômico entre processos
// para linhas curtas no NTFS e em POSIX). Não há bloqueio no caminho crítico;
// somente a rotação usa bloqueio, e ela é opcional quando há disputa.
// ---------------------------------------------------------------------------
const VALID=new Set(['focus','bash_compacted','skip','raw_recovery',
 // tipos legados lidos de registros antigos
 'prompt','read_planned','search_planned','shell_planned','repeat_read','repeat_search','broad_shell','tool_failure','turn_completed','status_sample']);
const SKIP_REASONS=new Set(['archive_off','disabled','unsupported','invalid_response','size','persisted','stderr','inspection','not_log','exit_code','no_saving','sensitive','internal']);
const MAX_LOG=1024*1024;
function appendRetry(file,line){
 const started=Date.now();
 for(;;){
  try{fs.appendFileSync(file,line,{encoding:'utf8',mode:0o600});return;}
  catch(error){
   if(error.code==='ENOENT'){ensureRoot();continue;}
   if(!TRANSIENT.has(error.code)||Date.now()-started>1000)throw error;
  }
 }
}
function rotateIfNeeded(logfile){
 let size;try{size=fs.statSync(logfile).size;}catch{return;}
 if(size<=MAX_LOG)return;
 try{
  locked(path.join(ROOT,'events.lock'),()=>{
   let current;try{current=fs.statSync(logfile).size;}catch{return;}
   if(current<=MAX_LOG)return;
   const dst=logfile+'.'+Date.now()+'-'+process.pid+'.previous';
   try{fs.renameSync(logfile,dst);}catch(error){if(!TRANSIENT.has(error.code)&&error.code!=='ENOENT')throw error;return;}
   const old=fs.readdirSync(ROOT).filter(x=>/^events\.jsonl\.\d+-\d+\.previous$/.test(x)).sort();
   for(const filename of old.slice(0,Math.max(0,old.length-3)))try{fs.rmSync(path.join(ROOT,filename),{force:true});}catch{}
  },{waitMs:150});
 }catch(error){if(error.code!=='NEXO_LOCK_TIMEOUT')reportError('rotacao',error);}
}
function safeInt(x,max=5_000_000_000){return Number.isSafeInteger(x)&&x>=0&&x<=max;}
function record(event,kind,extra={}){
 if(process.env.NEXO_DISABLE_TELEMETRY==='1'||!VALID.has(kind))return false;
 const payload={t:Date.now(),session:session(event),kind};
 if(typeof extra.tool==='string'&&/^(Read|Grep|Glob|Bash|PowerShell)$/.test(extra.tool))payload.tool=extra.tool;
 for(const field of ['count','size','beforeApprox','afterApprox','charsBefore','charsAfter','linesBefore','linesAfter','errorsPreserved'])
  if(safeInt(extra[field]))payload[field]=extra[field];
 if(kind==='skip'&&SKIP_REASONS.has(extra.reason))payload.reason=extra.reason;
 // Identificador anônimo da operação (hash de session_id|tool_use_id): permite aos leitores
 // ignorar o mesmo evento registrado duas vezes (hook duplicado, nova tentativa).
 if(typeof event?.tool_use_id==='string'&&event.tool_use_id&&event.tool_use_id.length<=512)
  payload.op=crypto.createHash('sha256').update('nexo-op\0'+(typeof event.session_id==='string'?event.session_id:'')+'|'+event.tool_use_id).digest('hex').slice(0,16);
 const logfile=path.join(ROOT,'events.jsonl');
 // Quebra de linha ANTES do registro: se um processo foi interrompido no meio de um append,
 // a linha parcial não "cola" no próximo evento (antes ambos eram perdidos). Leitores ignoram linhas vazias.
 try{ensureRoot();appendRetry(logfile,'\n'+JSON.stringify(payload));}
 catch(error){reportError('telemetria',error);return false;}
 rotateIfNeeded(logfile);
 return true;
}

function readEvents({home=null,last=5000}={}){
 const dir=home?path.join(home,'.nexo','agent'):ROOT;let rows=[];
 let files=[];try{files=fs.readdirSync(dir).filter(f=>/^events\.jsonl(?:\.\d+-\d+\.previous)?$/.test(f)).sort();}catch{return [];}
 // Arquivos .previous (mais antigos) primeiro; o atual por último.
 files.sort((a,b)=>(a==='events.jsonl')-(b==='events.jsonl')||a.localeCompare(b));
 for(const f of files){
  try{const p=path.join(dir,f);const st=fs.statSync(p);const len=Math.min(st.size,1536*1024);
   const fd=fs.openSync(p,'r');try{const buf=Buffer.alloc(len);fs.readSync(fd,buf,0,len,st.size-len);
    rows.push(...buf.toString('utf8').split('\n').slice(st.size>len?1:0).filter(Boolean));}finally{fs.closeSync(fd);}
  }catch{}
 }
 return rows.slice(-last);
}
// Relatório dividido por natureza da métrica. Nada aqui é token faturado.
function report({home=null,last=5000,sessionFilter=null}={}){
 const totals={events:0,byEvent:{},
  textReduction:{compactions:0,charsBefore:0,charsAfter:0,approxBefore:0,approxAfter:0},
  integrity:{errorsPreserved:0,rawRecoveries:0},
  context:{focusSuggestions:0,focusChars:0},
  diagnostics:{skipReasons:{}},
  recent:[]};
 const seenOps=new Set();
 for(const row of readEvents({home,last})){
  let e;try{e=JSON.parse(row);}catch{continue;}
  if(!e||!VALID.has(e.kind)||(sessionFilter&&e.session!==sessionFilter))continue;
  if(typeof e.op==='string'){const k=e.kind+'|'+e.op;if(seenOps.has(k))continue;seenOps.add(k);}
  totals.events++;totals.byEvent[e.kind]=(totals.byEvent[e.kind]||0)+1;
  if(e.kind==='bash_compacted'){
   const t=totals.textReduction;t.compactions++;
   if(safeInt(e.charsBefore)&&safeInt(e.charsAfter)){t.charsBefore+=e.charsBefore;t.charsAfter+=e.charsAfter;}
   if(safeInt(e.beforeApprox)&&safeInt(e.afterApprox)){t.approxBefore+=e.beforeApprox;t.approxAfter+=e.afterApprox;}
   if(safeInt(e.errorsPreserved))totals.integrity.errorsPreserved+=e.errorsPreserved;
  }
  if(e.kind==='raw_recovery')totals.integrity.rawRecoveries++;
  if(e.kind==='focus'){totals.context.focusSuggestions++;if(safeInt(e.size))totals.context.focusChars+=e.size;}
  if(e.kind==='skip'&&typeof e.reason==='string')totals.diagnostics.skipReasons[e.reason]=(totals.diagnostics.skipReasons[e.reason]||0)+1;
  if(['focus','bash_compacted','raw_recovery','skip'].includes(e.kind)){
   totals.recent.push({kind:e.kind,t:typeof e.t==='number'&&Number.isFinite(e.t)?e.t:null,...(typeof e.tool==='string'?{tool:e.tool}:{}),...(typeof e.reason==='string'?{reason:e.reason}:{})});
   if(totals.recent.length>15)totals.recent.shift();
  }
 }
 // Compatibilidade com consumidores 0.6.2.
 totals.shellCompactions=totals.textReduction.compactions;
 totals.focusSuggestions=totals.context.focusSuggestions;
 totals.rawRecoveries=totals.integrity.rawRecoveries;
 totals.localTextBeforeApprox=totals.textReduction.approxBefore;
 totals.localTextAfterApprox=totals.textReduction.approxAfter;
 totals.notice='Métricas locais observadas pelos hooks. Redução de texto ≠ tokens faturados; economia confirmada exige comparação A/B oficial.';
 return totals;
}
function statFingerprint(file){if(!file||typeof file!=='string')return null;try{const s=fs.statSync(file);if(!s.isFile())return null;return `${s.size}:${s.mtimeMs}`;}catch{return null;}}
module.exports={HOME,ROOT,digest,session,loadOptions,DEFAULT_OPTIONS,MODES,
 readEntry,updateEntry,listEntries,pruneState,pruneSessions,
 record,report,readEvents,reportError,statFingerprint,SKIP_REASONS};
