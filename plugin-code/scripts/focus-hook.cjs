'use strict';
// UserPromptSubmit: silencioso por padrão. Só acrescenta contexto quando o pedido
// cita um identificador ou arquivo que existe EXATAMENTE (e de forma inequívoca)
// no índice local, e somente uma vez por sessão para cada arquivo. Nunca lê
// conteúdo-fonte para a saída. Falha aberta: jamais bloqueia o prompt.
const {locateIdentifiers,identifiers}=require('./context.cjs');
const {record,loadOptions,session,digest,readEntry,updateEntry,pruneState,pruneSessions,reportError}=require('./agent-core.cjs');
const MAX_CONTEXT=320;
function response(event){
 if(process.env.NEXO_DISABLE_FOCUS==='1'||!event||event.hook_event_name!=='UserPromptSubmit'||typeof event.prompt!=='string'||typeof event.cwd!=='string')return null;
 if(event.prompt.length>60000||!identifiers(event.prompt).length)return null;// caminho comum: custo mínimo
 const options=loadOptions(event);if(!['assistir','rigoroso'].includes(options.mode)||!options.focus)return null;
 const plan=locateIdentifiers(event.cwd,event.prompt);
 if(!plan.matches.length)return null;
 const hash=session(event);
 // Orçamento ANTES de persistir: escolhe, na ordem de relevância, só os itens ainda não
 // sugeridos que cabem em MAX_CONTEXT, e marca como sugeridos somente os que serão emitidos.
 // (Antes, todos eram marcados e a mensagem inteira era descartada se passasse de 320.)
 const PREFIX='[NEXO] Localização no índice local: ',item=x=>`${x.file}${x.line?':'+x.line:''} (${x.why})`;
 const build=list=>PREFIX+list.map(item).join('; ');
 const chosen=[];
 for(const m of plan.matches){
  let seen=null;try{seen=readEntry(hash,digest('focus|'+m.file));}catch(error){reportError('foco',error);continue;}
  if(seen)continue;// já sugerido nesta sessão: não repetir contexto
  if(build([...chosen,m]).length<=MAX_CONTEXT)chosen.push(m);
 }
 const fresh=[];
 for(const m of chosen){
  try{
   const firstTime=updateEntry(hash,digest('focus|'+m.file),v=>v?{...v,repeat:(v.repeat||0)+1}:{at:Date.now()});
   if(!firstTime.repeat)fresh.push(m);// outro processo pode ter sugerido no intervalo
  }catch(error){reportError('foco',error);}
 }
 if(Math.random()<0.05){try{pruneState(hash);pruneSessions();}catch{}}
 if(!fresh.length)return null;
 const additionalContext=build(fresh);
 if(additionalContext.length>MAX_CONTEXT)return null;// defesa: subconjunto nunca é maior
 record(event,'focus',{count:fresh.length,size:additionalContext.length});
 return {hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext}};
}
async function main(){
 try{
  let bytes=0;const parts=[];
  for await(const part of process.stdin){bytes+=part.length;if(bytes>128*1024)return;parts.push(part);}
  const output=response(JSON.parse(Buffer.concat(parts).toString('utf8')));
  if(output)process.stdout.write(JSON.stringify(output)+'\n');
 }catch(error){reportError('foco',error);}
}
if(require.main===module)main();
module.exports={response,MAX_CONTEXT};
