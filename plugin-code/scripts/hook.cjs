'use strict';
// Claude Code PostToolUse. Never executes shell commands, sends network requests, or edits source files.
const path=require('node:path');
// Dependências carregadas sob demanda: o caso comum (saída < 5.000 caracteres)
// decide sem carregar compressor, estado, arquivo bruto ou estatísticas.
const lazy=file=>{let m;return ()=>m??=require(file);};
const C=lazy('./compression.cjs'),A=lazy('./agent-core.cjs'),R=lazy('./raw-store.cjs'),S=lazy('./stats-store.cjs');
const compress=(...a)=>C().compress(...a),estimate=(...a)=>C().estimate(...a),isLogLine=(...a)=>C().isLogLine(...a);
const record=(...a)=>A().record(...a),loadOptions=(...a)=>A().loadOptions(...a),reportError=(...a)=>A().reportError(...a);
const storeRaw=(...a)=>R().storeRaw(...a),archiveOnce=(...a)=>R().archiveOnce(...a),updateStats=(...a)=>S().updateStats(...a);
function readInput(){return new Promise((resolve,reject)=>{
  const chunks=[];let size=0;
  process.stdin.on('data',c=>{size+=c.length;if(size>10*1024*1024){reject(Error('input too large'));process.stdin.destroy();return;}chunks.push(c);});
  process.stdin.on('end',()=>resolve(Buffer.concat(chunks).toString('utf8')));process.stdin.on('error',reject);
});}
// Do not compact output that the agent explicitly requested to inspect as source.
// Compacting source listings can force a costly second read, as seen in a real session.
function isSourceInspection(command){
 if(typeof command!=='string')return false;
 // Minimal shell tokenization: words in quotes are operands, not executable names.
 const s=command.slice(0,12000),commands=[];let current=[],word='',quoted=null;
 function flush(){if(word){current.push(word);word='';}}
 function boundary(){flush();if(current.length)commands.push(current);current=[];}
 for(let i=0;i<s.length;i++){
  const ch=s[i];
  if(quoted){if(ch===quoted){quoted=null;}else if(ch==='\\'&&quoted==='"'&&i+1<s.length){word+=s[++i];}else word+=ch;continue;}
  if(ch==='"'||ch==="'"){quoted=ch;continue;}
  if(/\s/.test(ch)){flush();continue;}
  if(ch==='|'||ch===';'||ch==='&'){boundary();if(s[i+1]===ch)i++;continue;}
  word+=ch;
 }
 boundary();
 const readers=new Set(['cat','sed','head','tail','less','more','get-content','gc','select-string','type','diff','fc','rg','grep','findstr']);
 for(const words of commands){
  const tokens=words.filter(t=>!/^[A-Za-z_][\w]*=/.test(t));if(!tokens.length)continue;
  const exe=tokens[0].replace(/^.*[\/]/,'').replace(/\.(?:exe|cmd|ps1)$/i,'').toLowerCase();
  if(readers.has(exe))return true;
  if(exe==='find' && tokens.some((w,i)=>w==='-exec'&&readers.has((tokens[i+1]||'').toLowerCase())))return true;
  if(exe==='xargs'&&tokens.some(w=>readers.has(w.toLowerCase())))return true;
  if(exe==='git'&&['diff','show'].includes((tokens[1]||'').toLowerCase()))return true;
  if(['node','nodejs'].includes(exe)&&tokens.some(x=>['-e','--eval'].includes(x)))return true;
  if(['python','python3','py'].includes(exe)&&tokens.includes('-c'))return true;
  if(['sh','bash','powershell','pwsh'].includes(exe)&&tokens.some(x=>['-c','-Command'].includes(x)))return true;
 }
 // Command substitution really runs a reader, even inside a double-quoted argument.
 return /\$\(\s*(?:cat|sed|head|tail|rg|grep|git\s+diff)\b/i.test(s);
}
function isRepeatedLog(stdout){
 const lines=stdout.split(/\r?\n/);if(lines.length<35)return false;
 const sampled=lines.slice(0,Math.min(240,lines.length));
 const logLines=sampled.filter(isLogLine).length;
 return logLines>=Math.max(20,Math.floor(sampled.length*.55));
}
function operationalCwd(stderr){
 if(!stderr||!String(stderr).trim())return true;
 // Formato real observado no transcript: "\nShell cwd was reset to C:\\..." (com quebra
 // de linha INICIAL). A 0.6.2 usava trimEnd() e por isso nunca reconhecia o aviso.
 const value=String(stderr).replace(/\r\n/g,'\n').trim();
 return /^Shell cwd was reset to [^\n]+$/i.test(value);
}
// Saídas curtas são o caso comum: nenhum registro (custo zero). Só "quase
// oportunidades" (>= 5.000 caracteres) registram o motivo da não compactação.
const MIN_CHARS=5000;
function skip(input,reason,length){if(length>=MIN_CHARS)record(input,'skip',{reason});return null;}
function makeReplacement(input){
  if(!input||input.hook_event_name!=='PostToolUse'||process.env.NEXO_DISABLE_HOOKS==='1')return null;
  const tool=input.tool_name;
  // Read e Edit NUNCA são compactados: podem conter o código exato necessário.
  if(tool!=='Bash'&&tool!=='PowerShell')return null;
  const response=input.tool_response;
  if(!response||typeof response!=='object'||Array.isArray(response)||typeof response.stdout!=='string')return null;
  const length=response.stdout.length;
  if(length<MIN_CHARS)return null;
  const options=loadOptions(input);
  if(!['assistir','rigoroso'].includes(options.mode)||!options.compact)return skip(input,'disabled',length);
  // Sem arquivamento não há recuperação fiel: então também não há compactação.
  if(!options.archive||process.env.NEXO_RAW_ARCHIVE==='0')return skip(input,'archive_off',length);
  if(response.interrupted||response.isImage||length>3*1024*1024)return skip(input,'size',length);
  // Saída grande que o próprio Claude Code já guardou em arquivo (Claude Code 2.1.330: acima de ~30 KB):
  // o hook recebe um stdout CORTADO; arquivá-lo como "original completo" seria falso. PASS: o Claude Code
  // já mostra só uma prévia e mantém o arquivo integral acessível (medido no teste real de 23/11/2026).
  if(response.persistedOutputPath||(Number.isFinite(response.persistedOutputSize)&&response.persistedOutputSize>length))return skip(input,'persisted',length);
  // stderr relevante → original intacto. O aviso isolado de cwd do Claude Code não conta (F06).
  if(!operationalCwd(response.stderr))return skip(input,'stderr',length);
  if(isSourceInspection(input.tool_input?.command||input.tool_input?.script))return skip(input,'inspection',length);
  if(!isRepeatedLog(response.stdout))return skip(input,'not_log',length);
  // Pela documentação, PostToolUse só dispara em sucesso; se um código ≠ 0 vier, preservamos.
  const exitCode=response.exitCode??response.exit_code??0;
  if(typeof exitCode!=='number'||!Number.isSafeInteger(exitCode)||exitCode!==0)return skip(input,'exit_code',length);
  const mode=['preservar','equilibrar','resumir','lite','full','ultra'].includes(process.env.NEXO_MODE)?process.env.NEXO_MODE:'equilibrar';
  const r=compress(response.stdout,{mode});
  if(r.sensitive)return skip(input,'sensitive',length);
  // Benefício líquido: a prévia + a nota precisam economizar de verdade (>= 20% e >= 350 unidades).
  const NOTE_BUDGET='\n[NEXO: original completo (00000 linhas): C:/Users/xxxxxxxxxxxx/.nexo/raw/0000000000000-0000000000.txt · trechos exatos: mcp__nexo__recover_output id=0000000000000-0000000000.txt]';
  if(!r.changed||r.saved<350||estimate(r.text+NOTE_BUDGET)>r.before*.80)return skip(input,'no_saving',length);
  const totalLines=response.stdout.split(/\r?\n/).length;
  // Idempotência: a mesma operação (session_id|tool_use_id) gera no máximo UM original, UMA
  // estatística e UM evento; uma repetição recebe a mesma resposta, citando o mesmo original.
  const opId=typeof input.tool_use_id==='string'&&input.tool_use_id?`${input.session_id||''}|${input.tool_use_id}`:null;
  const commit=file=>{
   const text=r.text+`\n[NEXO: original completo (${totalLines} linhas): ${file} · trechos exatos: mcp__nexo__recover_output id=${path.basename(file)}]`;
   const delivered=estimate(text);
   if(delivered>r.before*.80){const e=Error('sem economia');e.code='NEXO_NO_SAVING';throw e;}
   let stats;try{stats=updateStats(tool,r.before,delivered,{charsBefore:length,charsAfter:text.length,id:opId??undefined});}
   catch(error){error.nexoComponent='estatisticas';throw error;}
   return {text,delivered,duplicate:stats?.duplicate===true};
  };
  let done;
  try{
   if(opId)done=archiveOnce(response.stdout,{key:opId,commit}).result;
   else{const file=storeRaw(response.stdout);try{done=commit(file);}catch(error){try{require('node:fs').unlinkSync(file);}catch{}throw error;}}
  }catch(error){
   if(error?.code==='NEXO_NO_SAVING')return skip(input,'no_saving',length);
   reportError(error?.nexoComponent==='estatisticas'?'estatisticas':'arquivo_bruto',error);return skip(input,'internal',length);
  }
  const {text,delivered}=done;
  if(!done.duplicate)record(input,'bash_compacted',{tool,size:Math.max(0,r.before-delivered),beforeApprox:r.before,afterApprox:delivered,
    charsBefore:length,charsAfter:text.length,linesBefore:totalLines,linesAfter:text.split('\n').length,errorsPreserved:r.errors??0});
  return {hookSpecificOutput:{hookEventName:'PostToolUse',updatedToolOutput:{...response,stdout:text}}};
}
async function main(){
  try {const raw=await readInput();const obj=JSON.parse(raw);const output=makeReplacement(obj);if(output)process.stdout.write(JSON.stringify(output)+'\n');}
  catch(error){ // Falha aberta: mantém a saída original; nunca bloqueia a tarefa.
    reportError('hook_bash',error);
  }
}
if(require.main===module)main();
module.exports={makeReplacement,isSourceInspection,isRepeatedLog,operationalCwd};
