'use strict';
// Totais de compactação: leitura-modificação-escrita serializada por bloqueio
// entre processos + escrita atômica com retentativa (Windows). Erros propagam:
// o chamador desiste da substituição e entrega a saída original.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {locked,writeAtomic,readRetry}=require('./file-lock.cjs');
const ROOT=(process.env.NEXO_HOME?path.resolve(process.env.NEXO_HOME):path.join(os.homedir(),'.nexo'));
const EMPTY=()=>({events:0,estimatedBefore:0,estimatedAfter:0,charsBefore:0,charsAfter:0,byTool:{}});
function updateStats(tool,before,after,{mode,decision,id,charsBefore,charsAfter}={}){
 if(!['Bash','PowerShell','manual'].includes(tool))throw Error('Ferramenta não reconhecida');
 if(![before,after].every(x=>Number.isSafeInteger(x)&&x>=0))throw Error('Métrica inválida');
 fs.mkdirSync(ROOT,{recursive:true,mode:0o700});
 return locked(path.join(ROOT,'stats.lock'),()=>{
  const file=path.join(ROOT,'stats.json');let stats=EMPTY();
  try{stats=JSON.parse(readRetry(file));}catch(e){if(e.code!=='ENOENT')throw e;}
  if(!stats||!Number.isSafeInteger(stats.events)||!stats.byTool||typeof stats.byTool!=='object')throw Error('Estatísticas anteriores inválidas: original mantido');
  const hashedId=typeof id==='string'&&id.length>0&&id.length<=512?crypto.createHash('sha256').update(id).digest('hex').slice(0,24):null;
  // Mesma operação já contada: nada é gravado; `duplicate` avisa o chamador (não vai para o disco).
  if(hashedId&&Array.isArray(stats.recentIds)&&stats.recentIds.includes(hashedId))return Object.assign(stats,{duplicate:true});
  if(hashedId)stats.recentIds=[...(Array.isArray(stats.recentIds)?stats.recentIds:[]),hashedId].slice(-2048);
  stats.events++;stats.estimatedBefore=(stats.estimatedBefore||0)+before;stats.estimatedAfter=(stats.estimatedAfter||0)+after;
  if(Number.isSafeInteger(charsBefore)&&Number.isSafeInteger(charsAfter)){stats.charsBefore=(stats.charsBefore||0)+charsBefore;stats.charsAfter=(stats.charsAfter||0)+charsAfter;}
  const item=stats.byTool[tool]||{events:0,before:0,after:0};item.events++;item.before+=before;item.after+=after;stats.byTool[tool]=item;
  if(mode){stats.byMode=stats.byMode||{};stats.byMode[mode]=(stats.byMode[mode]||0)+1;}
  if(decision){stats.decisions=stats.decisions||{compacted:0,preserved:0};stats.decisions[decision]=(stats.decisions[decision]||0)+1;}
  writeAtomic(file,JSON.stringify(stats,null,2));
  return stats;
 });
}
function readStats(){try{return JSON.parse(readRetry(path.join(ROOT,'stats.json')));}catch{return EMPTY();}}
module.exports={updateStats,readStats};
