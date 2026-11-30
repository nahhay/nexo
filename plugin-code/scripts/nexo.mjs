#!/usr/bin/env node
// Nexo CLI: local-only project audit, symbol indexing, loss-preserving compact previews.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {compress,estimate,detect}=require('./compression.cjs');
const {buildIndex,matchContext,ensureIndex}=require('./context.cjs');
const {report:agentReport}=require('./agent-core.cjs');
const {updateStats,readStats}=require('./stats-store.cjs');
const {prune}=require('./raw-store.cjs');
const args=process.argv.slice(2);
const help=`Nexo CLI (sem API, sem servidor)
  node nexo.mjs audit [pasta]      Analisa instruções CLAUDE.md/skills
  node nexo.mjs index [pasta]      Indexa nomes/símbolos incrementais
  node nexo.mjs search <termo> [pasta]  Busca no índice
  node nexo.mjs focus <pedido> [pasta]  Sugere arquivos relevantes sem abrir conteúdo
  node nexo.mjs compress <arquivo|-> [preservar|equilibrar|resumir]  Prévia comprimida
  node nexo.mjs report            Estatísticas locais de compactação
  node nexo.mjs agent-report      Eventos de comportamento (não tokens reais)
  node nexo.mjs painel            Eventos + último contexto/cota oficial disponível
  node nexo.mjs uso [arquivo.jsonl|--ultima [pasta]]  Uso REAL pelo transcript local: tokens por categoria, custo estimado, ferramentas, retrabalho (só agregados)
  node nexo.mjs uso --comparar <sem.jsonl> <com.jsonl>  Economia líquida estimada entre duas sessões equivalentes
  node nexo.mjs clear             Apaga estatísticas, telemetria e arquivos arquivados (mantém notas voluntárias)
  node nexo.mjs raw-prune         Remove explicitamente originais vencidos ou acima das cotas
  node nexo.mjs diagnostics       Motivos de não compactação de saídas >= 5.000 caracteres e erros internos
  node nexo.mjs note <texto>      Salva nota local (explicitamente)
  node nexo.mjs notes             Lê notas locais
  node nexo.mjs statusline        Recebe JSON oficial de status no stdin
  node nexo.mjs help
Estimativas de texto NÃO equivalem a tokens faturados nem limite da assinatura.`;
const HOME=(process.env.NEXO_HOME?path.resolve(process.env.NEXO_HOME):path.join(os.homedir(),'.nexo'));
const sessionRoot=process.cwd();
function mkdir(dir) {fs.mkdirSync(dir,{recursive:true,mode:0o700});}
function readJSON(file, fallback) {try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return fallback;}}
function writeJSON(file,obj) {mkdir(path.dirname(file));fs.writeFileSync(file,JSON.stringify(obj,null,2),{mode:0o600});}
const ignored=new Set(['node_modules','.git','.next','dist','build','target','.idea','.venv','venv','coverage','.nexo','vendor','.gradle']);
function walk(root,visit,{maxFiles=4000}={}) {
  const queue=[root];let seen=0;
  while(queue.length && seen<maxFiles){
    const dir=queue.shift();let entries=[];
    try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{continue;}
    for(const e of entries){
      if(e.isSymbolicLink())continue;
      if(e.isDirectory() && !ignored.has(e.name))queue.push(path.join(dir,e.name));
      if(e.isFile()) {seen++;visit(path.join(dir,e.name));if(seen>=maxFiles)break;}
    }
  }
  return {seen,limited:seen>=maxFiles};
}
function audit(root) {
  const files=[];
  const summary=walk(root,file=>{
    const rel=path.relative(root,file).replace(/\\/g,'/');
    if(/(^|\/)(CLAUDE\.md|AGENTS\.md|SKILL\.md|settings\.json|\.mcp\.json)$/.test(rel)) {
      try {const stat=fs.statSync(file);if(stat.size>512*1024)return;
      const text=fs.readFileSync(file,'utf8');files.push({file:rel,chars:text.length,tokensApprox:estimate(text),lines:text.split('\n').length});}catch{}
    }
  });
  files.sort((a,b)=>b.tokensApprox-a.tokensApprox);
  const total=files.reduce((n,f)=>n+f.tokensApprox,0);
  return {root,scanned:summary.seen,limited:summary.limited,files,totalApprox:total,
    findings:[total>6000?'Instruções locais potencialmente extensas: separar índice curto e detalhes sob demanda.':null,
      files.some(f=>f.tokensApprox>2500)?'Arquivo de instruções longo: revisar manualmente para carregamento progressivo.':null,
      summary.limited?'Limite de 4000 arquivos alcançado; auditoria parcial.':null].filter(Boolean),
    caveat:'Soma heurística dos arquivos encontrados; NÃO representa startup real nem tudo que o Claude efetivamente carrega.'};
}
function search(root,term) {
  const db=readJSON(path.join(root,'.nexo','index.json'),null);
  if(!db)throw Error('Índice não encontrado. Execute: nexo index [pasta]');
  const q=term.toLowerCase();return Object.entries(db.files).filter(([file,data])=>file.toLowerCase().includes(q)||(data.symbols||[]).some(s=>s.toLowerCase().includes(q))).slice(0,30).map(([file,data])=>({file,symbols:(data.symbols||[]).filter(s=>s.toLowerCase().includes(q)).slice(0,8)}));
}
async function stdin(limit=20*1024*1024) {
  const chunks=[];let total=0;
  for await(const chunk of process.stdin) {total+=chunk.length;if(total>limit)throw Error('Entrada grande demais para este comando');chunks.push(chunk);}
  return Buffer.concat(chunks).toString('utf8');
}
try {
  const [cmd,...rest]=args;
  if(!cmd||cmd==='help'||cmd==='--help'){console.log(help);}
  else if(cmd==='audit')console.log(JSON.stringify(audit(path.resolve(rest[0]||'.')),null,2));
  else if(cmd==='index')console.log(JSON.stringify(buildIndex(path.resolve(rest[0]||'.')),null,2));
  else if(cmd==='search'){
    if(!rest[0])throw Error('Informe um termo.');
    console.log(JSON.stringify(search(path.resolve(rest[1]||'.'),rest[0]),null,2));
  } else if(cmd==='focus'){
    if(!rest[0])throw Error('Informe a tarefa entre aspas.');
    const root=path.resolve(rest[1]||'.');
    ensureIndex(root);
    console.log(JSON.stringify(matchContext(root,rest[0],{top:6}),null,2));
  } else if(cmd==='compress'){
    if(!rest[0])throw Error('Informe arquivo ou - para stdin.');
    const source=rest[0]==='-'?await stdin():fs.readFileSync(path.resolve(rest[0]),'utf8');
    const mode=rest[1]||'equilibrar';
    const result=compress(source,{mode});
    // Manual CLI and hook must share the same cross-process metric lock.
    try{updateStats('manual',result.before,result.after,{mode,decision:result.changed?'compacted':'preserved'});}
    catch(e){console.error('Nexo: métricas não persistidas; saída original de entrada não foi alterada.');}
    console.log(`${result.text}${result.changed?'\n[NEXO: saída resumida; original preservado na entrada]':''}`);
    console.error(`Nexo: ${result.format}, ~${result.before} → ~${result.after} tokens de TEXTO estimados; não é custo real.`);
  } else if(cmd==='uso') {
    // Opt-in: lê o transcript local que o Claude Code grava; imprime só agregados (nada de conteúdo).
    const {analyzeFile,netSavings}=require('./transcript-usage.cjs');
    const projects=path.join(process.env.CLAUDE_CONFIG_DIR||path.join(os.homedir(),'.claude'),'projects');
    const latest=dir=>{const folder=path.join(projects,path.resolve(dir).replace(/[^a-zA-Z0-9]/g,'-'));
      const files=fs.readdirSync(folder).filter(f=>f.endsWith('.jsonl')).map(f=>({f:path.join(folder,f),m:fs.statSync(path.join(folder,f)).mtimeMs})).sort((a,b)=>b.m-a.m);
      if(!files.length)throw Error('Nenhum transcript encontrado para esta pasta.');return files[0].f;};
    if(rest[0]==='--comparar'){
      if(!rest[1]||!rest[2])throw Error('Uso: uso --comparar <sem-nexo.jsonl> <com-nexo.jsonl>');
      const a=analyzeFile(path.resolve(rest[1])),b=analyzeFile(path.resolve(rest[2]));
      console.log(JSON.stringify({semNexo:a,comNexo:b,economiaLiquidaPercentual:netSavings(a,b),
        aviso:'Uma comparação isolada não prova economia: repita pares equivalentes (mesmo prompt, modelo, esforço e repositório restaurado).'},null,2));
    }else{
      const file=rest[0]==='--ultima'||!rest[0]?latest(rest[1]||'.'):path.resolve(rest[0]);
      console.log(JSON.stringify(analyzeFile(file),null,2));
    }
  } else if(cmd==='raw-prune') {
    console.log(JSON.stringify(prune({explicit:true}),null,2));
  } else if(cmd==='diagnostics') {
    const errors=[];try{for(const l of fs.readFileSync(path.join(HOME,'agent','errors.jsonl'),'utf8').split('\n').filter(Boolean).slice(-200)){try{errors.push(JSON.parse(l));}catch{}}}catch{}
    const byCode={};for(const e of errors){const k=`${e.component}:${e.code}`;byCode[k]=(byCode[k]||0)+1;}
    console.log(JSON.stringify({skipReasons:agentReport().diagnostics.skipReasons,internalErrors:byCode,
      notice:'Motivos registrados apenas para saídas Bash/PowerShell com 5.000+ caracteres. Erros internos: componente e código, sem conteúdo.'},null,2));
  } else if(cmd==='report') {
    const {recentIds,...d}=readStats();
    console.log(JSON.stringify({...d,savedTextApprox:Math.max(0,(d.estimatedBefore||0)-(d.estimatedAfter||0)),
      removedChars:Math.max(0,(d.charsBefore||0)-(d.charsAfter||0)),
      notice:'Redução de TEXTO local em saídas substituídas (caracteres reais; unidades aproximadas). Não são tokens faturados nem economia confirmada.'},null,2));
  } else if(cmd==='agent-report') {
    console.log(JSON.stringify(agentReport(),null,2));
  } else if(cmd==='painel') {
    const file=path.join(HOME,'metrics.jsonl');let latest=null;
    try {const lines=fs.readFileSync(file,'utf8').trim().split('\n');latest=JSON.parse(lines.at(-1));}catch{}
    const events=agentReport({sessionFilter:latest?.sessionHash||null});
    const official=latest?{at:latest.at,contextPercent:latest.contextPercent,contextWindowSize:latest.contextWindowSize,
      lastCallInputTokens:latest.inputTokens,lastCallOutputTokens:latest.outputTokens,
      cacheReadTokens:latest.cacheReadTokens,cacheCreatedTokens:latest.cacheCreatedTokens,
      fiveHourPercent:latest.fiveHourPercent,sevenDayPercent:latest.sevenDayPercent,
      note:'Valores fornecidos pelo Claude Code à barra; entrada/saída são da última chamada, não total da sessão.'}:null;
    console.log(JSON.stringify({events,official,officialStatus:official?'Disponível':'Sem amostra oficial; inicie Claude Code com a barra ativa.',verifiedSavings:null,
      notice:'Não é possível provar tokens evitados apenas com hooks. Compare sessões equivalentes para medir diferença real.'},null,2));
  } else if(cmd==='clear') {
    const stat=path.join(HOME,'stats.json');if(fs.existsSync(stat))fs.unlinkSync(stat);
    fs.rmSync(path.join(HOME,'raw'),{recursive:true,force:true});
    fs.rmSync(path.join(HOME,'raw-policy.json'),{force:true});
    fs.rmSync(path.join(HOME,'diagnostics.json'),{force:true});
    fs.rmSync(path.join(HOME,'agent'),{recursive:true,force:true});
    for(const f of ['metrics.jsonl','metrics.jsonl.previous'])fs.rmSync(path.join(HOME,f),{force:true});
    console.log('Estatísticas, telemetria e saídas arquivadas removidas. Notas voluntárias preservadas.');
  } else if(cmd==='note') {
    if(!rest.length)throw Error('Informe texto para salvar.');
    const file=path.join(sessionRoot,'.nexo','notes.json');const notes=readJSON(file,[]);
    notes.push({at:new Date().toISOString(),text:rest.join(' ').slice(0,3000)});
    writeJSON(file,notes.slice(-40));console.log('Nota salva localmente.');
  } else if(cmd==='notes') {
    console.log(JSON.stringify(readJSON(path.join(sessionRoot,'.nexo','notes.json'),[]),null,2));
  } else if(cmd==='statusline') {
    const json=JSON.parse(await stdin());const c=json.context_window||{};
    const p=Number.isFinite(c.used_percentage)?`${Math.round(c.used_percentage)}%`:'n/d';
    console.log(`Nexo | contexto Claude Code: ${p} | entrada ${c.total_input_tokens??'n/d'} | saída ${c.total_output_tokens??'n/d'} | Nexo Web: só estimativas`);
  } else throw Error('Comando desconhecido. Use help.');
}catch(e){console.error('Nexo:',e.message);process.exitCode=1;}
