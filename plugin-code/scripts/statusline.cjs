#!/usr/bin/env node
/* Nexo Code status line — uses official Claude Code JSON on stdin.
   No network. Saves strictly numeric samples (plus an anonymous session hash) to ~/.nexo/metrics.jsonl,
   read by `nexo.mjs painel`; rotated at 1 MB. Set NEXO_RECORD_METRICS=0 to save nothing.
   Does not claim these are a remaining-token balance. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {report:agentReport}=require('./agent-core.cjs');
const {renameRetry,TRANSIENT}=require('./file-lock.cjs');
const number=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
function parse(raw){
 const d=typeof raw==='string'?JSON.parse(raw):raw;
 const context=d.context_window||{},last=context.current_usage||{},rl=d.rate_limits||{};
 return {at:new Date().toISOString(),sessionHash:typeof d.session_id==='string'?crypto.createHash('sha256').update(d.session_id).digest('hex').slice(0,20):null,
   totalCostUsd:number(d.cost?.total_cost_usd),contextPercent:number(context.used_percentage),
   contextWindowSize:number(context.context_window_size),
   inputTokens:number(last.input_tokens),outputTokens:number(last.output_tokens),
   cacheReadTokens:number(last.cache_read_input_tokens),cacheCreatedTokens:number(last.cache_creation_input_tokens),
   fiveHourPercent:number(rl.five_hour?.used_percentage),sevenDayPercent:number(rl.seven_day?.used_percentage)};
}
const pct=x=>x===null?'—':x.toFixed(1)+'%';
function display(x,{agent=null}={}){const rest=agent?` · compactações ${agent.shellCompactions}`:'';return `Nexo · contexto ${pct(x.contextPercent)} · entrada ${x.inputTokens??'—'} · saída ${x.outputTokens??'—'} · cota 5h ${pct(x.fiveHourPercent)} · 7d ${pct(x.sevenDayPercent)}${rest}`;}
function save(x,{home=null}={}){
 const dir=home?path.join(home,'.nexo'):(process.env.NEXO_HOME?path.resolve(process.env.NEXO_HOME):path.join(os.homedir(),'.nexo'));fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const dest=path.join(dir,'metrics.jsonl');
 try{if(fs.statSync(dest).size>1024*1024)renameRetry(dest,dest+'.previous');}catch(error){if(error.code!=='ENOENT'&&!TRANSIENT.has(error.code))throw error;}
 fs.appendFileSync(dest,JSON.stringify(x)+'\n',{encoding:'utf8',mode:0o600});
 return dest;
}
async function main(){
 let input='';for await(const chunk of process.stdin){input+=chunk;if(input.length>1_000_000)throw new Error('JSON muito grande');}
 if(!input.trim())return;
 const snapshot=parse(input);
 process.stdout.write(display(snapshot,{agent:agentReport({sessionFilter:snapshot.sessionHash})})+'\n');
 if(process.env.NEXO_RECORD_METRICS!=='0')save(snapshot);
}
if(require.main===module)main().catch(()=>process.stdout.write('Nexo · métricas indisponíveis\n'));
module.exports={parse,display,save};
