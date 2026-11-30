'use strict';
// Diagnóstico LOCAL e opt-in (só roda quando a usuária pede) do uso REAL de uma sessão, a partir
// do transcript JSONL que o próprio Claude Code grava. Lê campos estruturais (usage, nomes de
// ferramentas, tamanhos); NUNCA devolve prompts, comandos, caminhos, código ou saídas, e não grava nada.
//
// Contagem sem duplicar: o transcript repete o MESMO `usage` em cada bloco de uma mensagem
// (pensamento, texto, ferramenta); somamos cada `message.id` uma única vez.
// Custo: estimativa por tabela de preços de lista (USD por milhão de tokens, referência local de
// 03/11/2026, sujeita a mudança); não é fatura. Modelo sem preço conhecido → custo indisponível.
const PRICES=[
 // [prefixo do id, entrada, saída, leitura de cache, escrita 5 min, escrita 1 h]
 ['claude-fable-5-2',8,40,0.20,10,16],['claude-mythos-5-2',8,40,0.20,10,16],
 ['claude-fable-5-1',10,50,0.25,12.5,20],['claude-mythos-5-1',10,50,0.25,12.5,20],
 ['claude-fable-5',10,50,1,12.5,20],['claude-mythos-5',10,50,1,12.5,20],
 ['claude-opus-5-5',4,20,0.20,5,8],['claude-opus-5',5,25,0.5,6.25,10],
 ['claude-opus-4-8',5,25,0.5,6.25,10],['claude-opus-4-7',5,25,0.5,6.25,10],['claude-opus-4-6',5,25,0.5,6.25,10],
 ['claude-sonnet-5-5',2,10,0.10,2.5,4],['claude-sonnet-5',2,10,0.2,2.5,4],['claude-sonnet-4-6',3,15,0.3,3.75,6],
 ['claude-haiku-5-5',0.10,0.50,0.01,0.125,0.20],['claude-haiku-4-5',1,5,0.1,1.25,2],
];
const PRICE_NOTE='Estimativa por preços de lista (referência 03/11/2026; Haiku 5.5 na faixa até 100 mil tokens). Não é fatura; na assinatura, o uso dentro do plano não é cobrado em dólares.';
function priceFor(model){
 if(typeof model!=='string')return null;
 const id=model.toLowerCase().replace(/^(?:anthropic\.|us\.anthropic\.|eu\.anthropic\.)/,'').replace(/\[.*\]$/,'');
 // o prefixo mais longo vence (claude-opus-5-5 antes de claude-opus-5)
 let best=null;for(const p of PRICES)if((id===p[0]||id.startsWith(p[0]+'-')||id.startsWith(p[0]+'@'))&&(!best||p[0].length>best[0].length))best=p;
 return best?{model:best[0],input:best[1],output:best[2],cacheRead:best[3],cacheWrite5m:best[4],cacheWrite1h:best[5]}:null;
}
const nat=x=>Number.isSafeInteger(x)&&x>=0?x:0;
const SAFE_NAME=/^[\w.:@-]{1,80}$/;
const NOTE=/^\[NEXO: original completo \(\d+ linhas\): (.*) · trechos exatos: mcp__nexo__recover_output id=(\d{13}-[a-f0-9]{10}\.txt)\]$/;
// O hook põe a nota como ÚLTIMA linha do texto que entrega; o Claude Code pode acrescentar linhas
// DEPOIS dela (observado em transcripts reais): o aviso de cwd (o único stderr que o hook aceita) e o
// fecho do invólucro de saída já guardada em arquivo. Outra linha depois da nota → não confirmada.
const TRAILER=/^(?:Shell cwd was reset to .+|<\/persisted-output>)$/;
const SHELLS=new Set(['Bash','PowerShell']);
function noteOf(text){
 const lines=text.replace(/\r\n/g,'\n').split('\n');
 for(let i=lines.length-1;i>=0;i--){
  const line=lines[i].trimEnd();
  if(!line||TRAILER.test(line))continue;
  const m=NOTE.exec(line);if(!m)return null;
  // coerência interna: o id citado é o nome do arquivo bruto citado na mesma nota
  const file=m[1],base=file.slice(Math.max(file.lastIndexOf('/'),file.lastIndexOf('\\'))+1);
  if(base!==m[2])return null;
  // Nota dentro da prévia de uma saída que o Claude Code já guardou (comportamento da 0.6.3): o
  // hook compactou um stdout CORTADO. A 0.6.4 deixa essas saídas passar (motivo 'persisted').
  return {persisted:lines.slice(0,i).some(x=>x.trim()==='<persisted-output>')};
 }
 return null;
}
const hasNoteLine=text=>text.replace(/\r\n/g,'\n').split('\n').some(l=>NOTE.test(l.trimEnd()));
function emptyBucket(){return {apiCalls:0,input:0,cacheWrite:0,cacheWrite5m:0,cacheWrite1h:0,cacheRead:0,output:0,costUsd:0,unpriced:0};}
function addUsage(b,u,model){
 const input=nat(u.input_tokens),output=nat(u.output_tokens),read=nat(u.cache_read_input_tokens),write=nat(u.cache_creation_input_tokens);
 const w5=nat(u.cache_creation?.ephemeral_5m_input_tokens),w1=nat(u.cache_creation?.ephemeral_1h_input_tokens);
 // sem detalhamento por duração, a escrita é contada como 5 min (como o /cost faz)
 const split5=(w5+w1)>0?w5+Math.max(0,write-w5-w1):write,split1=(w5+w1)>0?w1:0;
 b.apiCalls++;b.input+=input;b.output+=output;b.cacheRead+=read;b.cacheWrite+=write;b.cacheWrite5m+=split5;b.cacheWrite1h+=split1;
 const p=priceFor(model);
 if(!p){b.unpriced++;return;}
 b.costUsd+=(input*p.input+output*p.output+read*p.cacheRead+split5*p.cacheWrite5m+split1*p.cacheWrite1h)/1e6;
}
const USAGE_KEYS=['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens'],CACHE_KEYS=['ephemeral_5m_input_tokens','ephemeral_1h_input_tokens'];
function mergeUsage(a,u){
 for(const k of USAGE_KEYS)a[k]=Math.max(nat(a[k]),nat(u[k]));
 if(u.cache_creation&&typeof u.cache_creation==='object'){a.cache_creation=a.cache_creation||{};for(const k of CACHE_KEYS)a.cache_creation[k]=Math.max(nat(a.cache_creation[k]),nat(u.cache_creation[k]));}
 return a;
}
function textOf(content){
 if(typeof content==='string')return content;
 // blocos {type:'text',text} ou, nos anexos de hook, lista de strings
 if(Array.isArray(content))return content.map(c=>typeof c==='string'?c:typeof c?.text==='string'?c.text:'').join('\n');
 return '';
}
function analyze(text){
 const out={linhas:0,linhasInvalidas:0,mensagensDuplicadasIgnoradas:0,principal:emptyBucket(),subagentes:emptyBucket(),
  modelos:{},turnosDoUsuario:0,ferramentas:{},resultados:{total:0,caracteres:0,porFerramenta:{},erros:0},
  nexo:{compactacoesVistas:0,compactacoesSobreSaidaPersistida:0,notasNaoConfirmadas:0,recuperacoes:0,contextoAcrescentado:{vezes:0,caracteres:0}},
  retrabalho:{releiturasSemEdicao:0,comandosRepetidos:0},compactacoesDaConversa:0,operacoesDuplicadasIgnoradas:0,
  custo:{usd:null,observacao:PRICE_NOTE}};
 let final=null;const seen=new Map(),loose=[],toolName=new Map(),reads=new Map(),edits=new Map(),commands=new Set(),uses=new Set(),results=new Set();
 for(const line of String(text).split('\n')){
  if(!line.trim())continue;out.linhas++;
  let o;try{o=JSON.parse(line);}catch{out.linhasInvalidas++;continue;}
  if(!o||typeof o!=='object')continue;
  if(o.isCompactSummary===true)out.compactacoesDaConversa++;
  if(o.type==='result'&&o.usage&&typeof o.usage==='object')final=o;// só existe no stream-json do claude -p
  if(o.type==='attachment'&&o.attachment?.type==='hook_additional_context'){
   const t=textOf(o.attachment.content);if(t.includes('[NEXO]')){out.nexo.contextoAcrescentado.vezes++;out.nexo.contextoAcrescentado.caracteres+=t.length;}
  }
  const m=o.message;if(!m||typeof m!=='object')continue;
  if(o.type==='assistant'){
   const id=typeof m.id==='string'?m.id:null;
   if(m.usage&&typeof m.usage==='object'){
    // A mesma mensagem aparece em várias linhas (um bloco por linha). Entrada e cache se repetem, mas a
    // SAÍDA cresce enquanto a resposta é gerada (stream-json real: 49 → 590). Vale o maior valor de cada
    // campo por message.id (o final), somado uma única vez no fim.
    if(id&&seen.has(id)){out.mensagensDuplicadasIgnoradas++;mergeUsage(seen.get(id).usage,m.usage);}
    else{const entry={usage:mergeUsage({},m.usage),model:m.model,side:o.isSidechain===true};if(id)seen.set(id,entry);else loose.push(entry);
     if(typeof m.model==='string'&&SAFE_NAME.test(m.model))out.modelos[m.model]=(out.modelos[m.model]||0)+1;}
   }
   for(const b of Array.isArray(m.content)?m.content:[]){
    if(b?.type!=='tool_use')continue;
    // a mesma chamada gravada de novo (sessão retomada/duplicada) conta uma única vez
    if(typeof b.id==='string'){if(uses.has(b.id)){out.operacoesDuplicadasIgnoradas++;continue;}uses.add(b.id);}
    const name=typeof b.name==='string'&&SAFE_NAME.test(b.name)?b.name:'outra';
    if(typeof b.id==='string')toolName.set(b.id,name);
    if(o.isSidechain!==true)out.ferramentas[name]=(out.ferramentas[name]||0)+1;
    if(/recover_output$/.test(name))out.nexo.recuperacoes++;
    const input=b.input&&typeof b.input==='object'?b.input:{};
    // Retrabalho: mesmo arquivo/intervalo lido de novo sem edição no meio; mesmo comando repetido.
    if(name==='Read'&&typeof input.file_path==='string'){
     const k=`${input.file_path}|${input.offset??''}|${input.limit??''}`,version=edits.get(input.file_path)??0;
     if(reads.get(k)===version)out.retrabalho.releiturasSemEdicao++;// nenhuma edição (Edit/Write) desde a última leitura
     reads.set(k,version);
    }
    if(['Edit','Write','MultiEdit','NotebookEdit'].includes(name)&&typeof (input.file_path??input.notebook_path)==='string'){
     const f=input.file_path??input.notebook_path;edits.set(f,(edits.get(f)??0)+1);
    }
    if((name==='Bash'||name==='PowerShell')&&typeof input.command==='string'){
     if(commands.has(input.command))out.retrabalho.comandosRepetidos++;else commands.add(input.command);
    }
   }
  }else if(o.type==='user'){
   const content=m.content;
   if(o.isMeta!==true&&o.isSidechain!==true&&(typeof content==='string'?content.trim().length>0:Array.isArray(content)&&content.some(c=>c?.type==='text')))out.turnosDoUsuario++;
   for(const b of Array.isArray(content)?content:[]){
    if(b?.type!=='tool_result')continue;
    if(typeof b.tool_use_id==='string'){if(results.has(b.tool_use_id)){out.operacoesDuplicadasIgnoradas++;continue;}results.add(b.tool_use_id);}
    const name=toolName.get(b.tool_use_id)||'outra';const t=textOf(b.content);
    out.resultados.total++;out.resultados.caracteres+=t.length;if(b.is_error===true)out.resultados.erros++;
    const r=out.resultados.porFerramenta[name]||(out.resultados.porFerramenta[name]={vezes:0,caracteres:0});r.vezes++;r.caracteres+=t.length;
    // Compactação = resultado de Bash/PowerShell cuja última linha de conteúdo é uma nota válida do hook.
    // Nota em outra posição, de outra ferramenta ou de ferramenta desconhecida → só "não confirmada".
    if(t.includes('[NEXO: original completo')){
     const n=SHELLS.has(name)?noteOf(t):null;
     if(n){out.nexo.compactacoesVistas++;if(n.persisted)out.nexo.compactacoesSobreSaidaPersistida++;}
     else if(hasNoteLine(t))out.nexo.notasNaoConfirmadas++;
    }
   }
  }
 }
 for(const e of [...seen.values(),...loose])addUsage(e.side?out.subagentes:out.principal,e.usage,e.model);
 const all=[out.principal,out.subagentes];
 out.custo.usd=all.some(b=>b.unpriced>0)?null:Math.round(all.reduce((n,b)=>n+b.costUsd,0)*1e6)/1e6;
 for(const b of all)b.costUsd=b.unpriced>0?null:Math.round(b.costUsd*1e6)/1e6;
 out.custo.fonte='tabela de preços × uso final de cada mensagem (transcript)';
 // Stream-json (claude -p): cada linha da mensagem traz a saída PARCIAL do início (medido: 17, 24, 8 contra
 // 590 no total); o valor final só vem na linha result. Transcript interativo: o valor final se repete.
 if(final){const u=final.usage;
  out.totaisDoClaudeCode={entrada:nat(u.input_tokens),cacheCriado:nat(u.cache_creation_input_tokens),cacheLido:nat(u.cache_read_input_tokens),saida:nat(u.output_tokens),
   custoUsd:Number.isFinite(final.total_cost_usd)?Math.round(final.total_cost_usd*1e6)/1e6:null};
  if(out.totaisDoClaudeCode.custoUsd!==null){out.custo.usd=out.totaisDoClaudeCode.custoUsd;out.custo.fonte='total_cost_usd do Claude Code (linha result do stream-json)';}
  if(out.totaisDoClaudeCode.saida>out.principal.output+out.subagentes.output)
   out.custo.aviso='Stream-json: a saída por mensagem é parcial; os totais corretos estão em totaisDoClaudeCode.';
 }
 out.nexo.taxaDeRecuperacao=out.nexo.compactacoesVistas?Math.round(100*out.nexo.recuperacoes/out.nexo.compactacoesVistas)/100:null;
 return out;
}
function analyzeFile(file){return analyze(require('node:fs').readFileSync(file,'utf8'));}
// economia_liquida = 100 × (custo_sem − custo_com) / custo_sem
function netSavings(withoutNexo,withNexo){
 const a=withoutNexo?.custo?.usd,b=withNexo?.custo?.usd;
 return Number.isFinite(a)&&Number.isFinite(b)&&a>0?Math.round(10000*(a-b)/a)/100:null;
}
module.exports={analyze,analyzeFile,priceFor,netSavings,PRICES,PRICE_NOTE};
