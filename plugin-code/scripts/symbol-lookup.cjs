'use strict';
// Navegação progressiva sob demanda (índice → assinatura → corpo exato → arquivo integral via Read).
// Só dados determinísticos e verificáveis do projeto local: nada de modelos, rede ou alteração de arquivos.
//  posicao    (padrão, igual à 0.6.3): arquivo, linha e coluna de cada definição indexada.
//  assinatura linha(s) da declaração e intervalo do bloco [linha, fim], com o método da verificação.
//  corpo      texto EXATO do bloco, lido agora do arquivo (mtime/tamanho iguais ao índice e nome na linha);
//             o FIM do bloco é heurístico (chaves balanceadas / indentação) e vem rotulado como tal.
//             Nome com várias definições → opções; nunca escolhe uma arbitrariamente (use `file`).
//  mapa       símbolos de um arquivo ou pasta (relativo ao projeto), em ordem, com orçamento.
// O índice nunca impede ler o original: quando algo não é verificável, a resposta diz para usar Read.
const fs=require('node:fs');
const path=require('node:path');
const {readIndex,accessibleRoot,ensureIndex,SYMBOL_SCANNER_REVISION}=require('./context.cjs');
const DETAILS=['posicao','assinatura','corpo','mapa'];
const PROTECTED=/(^|\/)(?:\.env(?:\..*)?|credentials(?:\..*)?|secrets?(?:\..*)?|id_rsa|id_ed25519|\.npmrc|\.pypirc|service[-_]?account(?:\..*)?)$/i;
const BRACES=/\.(?:java|kt|kts|scala|js|cjs|mjs|jsx|ts|tsx|cs|go|rs|c|cc|cpp|h|hpp|swift|php|dart)$/i;
const MAX_BODY_LINES=400,MAX_BODY_CHARS=24000,MAP_BUDGET=3000;
const safeRel=rel=>typeof rel==='string'&&rel.length<=4096&&!rel.startsWith('/')&&!/^[A-Za-z]:/.test(rel)&&!rel.split(/[\\/]/).includes('..')&&!/[\r\n\0]/.test(rel)&&!PROTECTED.test(rel.replace(/\\/g,'/'));
// Fim do bloco por chaves balanceadas, ignorando strings, caracteres e comentários (aproximação léxica
// honesta: template literals com ${} aninhado contam como string). Declaração sem corpo (;) termina na linha.
function braceEnd(lines,start){
 let depth=0,opened=false,inBlock=false,q=null;
 for(let i=start;i<lines.length&&i<start+5000;i++){
  const s=lines[i];
  for(let k=0;k<s.length;k++){
   const c=s[k],n=s[k+1];
   if(inBlock){if(c==='*'&&n==='/'){inBlock=false;k++;}continue;}
   if(q){if(c==='\\'){k++;continue;}if(c===q)q=null;continue;}
   if(c==='/'&&n==='/')break;
   if(c==='/'&&n==='*'){inBlock=true;k++;continue;}
   if(c==='"'||c==='`'||(c==="'"&&!/[A-Za-z0-9_]/.test(s[k-1]||''))){q=c;continue;}
   if(c==='{'){depth++;opened=true;}
   else if(c==='}'){depth--;if(opened&&depth===0)return {end:i+1,metodo:'heurística: chaves balanceadas'};if(depth<0)return null;}
   else if(c===';'&&!opened&&depth===0)return {end:i+1,metodo:'heurística: declaração sem corpo'};
  }
  if(q!=='`')q=null;// strings comuns não atravessam linhas; template literal pode
  if(!opened&&i>start+8)return null;// declaração sem "{" próximo: não verificável
 }
 return null;
}
// Python: decoradores imediatamente acima entram no bloco; o corpo vai até a última linha mais indentada.
function indentEnd(lines,start){
 const indent=l=>l.match(/^[ \t]*/)[0].replace(/\t/g,'    ').length;
 const base=indent(lines[start]);let end=start+1,i=start+1;
 // assinatura em várias linhas: até a linha que termina com ':'
 while(i<lines.length&&!/:\s*(?:#.*)?$/.test(lines[i-1])&&i<start+12)i++;
 end=i;
 for(;i<lines.length;i++){const l=lines[i];if(!l.trim())continue;if(indent(l)<=base)break;end=i+1;}
 let first=start;while(first>0&&/^\s*@/.test(lines[first-1])&&indent(lines[first-1])===base)first--;
 return {start:first+1,end,metodo:'heurística: indentação'};
}
// Validação do fim heurístico (sem outro parser): na dúvida, "não verificável" e a resposta manda usar Read.
const lead=l=>l.match(/^[ \t]*/)[0].replace(/\t/g,'    ').length;
// Contagem enganada (text block Java/Kotlin """ com chave, chave de regex como \d{4}) costuma terminar
// num } de outro nível ou no meio de outra instrução. Aceito: } no início da linha ALINHADO com a
// declaração, ou estilo compacto (código e } no fim da linha) sem recuo menor que o da declaração.
function closesBlock(end,start){
 const e=lead(end),s=lead(start),t=end.trim();
 if(e<s)return false;// fechou num nível mais externo
 if(t.startsWith('}'))return e===s;
 return /\}[\s;,)]*(?:\/\/.*|\/\*.*\*\/)?$/.test(t);
}
// Python: string de aspas triplas aberta no meio do bloco (linha sem recuo dentro dela) corta o corpo.
const triplesClosed=rows=>{const s=rows.join('\n');return (s.split('"""').length-1)%2===0&&(s.split("'''").length-1)%2===0;};
function blockOf(lines,line,file){
 const i=line-1;if(i<0||i>=lines.length)return null;
 if(/\.py$/i.test(file)){const r=indentEnd(lines,i);return triplesClosed(lines.slice(r.start-1,r.end))?r:null;}
 if(BRACES.test(file)){const r=braceEnd(lines,i);
  if(r&&r.metodo==='heurística: chaves balanceadas'&&r.end-1>i&&!closesBlock(lines[r.end-1],lines[i]))return null;
  return r?{start:line,...r}:null;}
 return null;
}
function currentFile(root,rel,info){
 const abs=path.join(root,rel);let st;
 try{st=fs.lstatSync(abs);}catch{return null;}
 if(!st.isFile()||st.isSymbolicLink()||st.size!==info.size||st.mtimeMs!==info.mtimeMs||st.size>400000)return null;// alterado desde a indexação
 try{return fs.readFileSync(abs,'utf8').split(/\r?\n/);}catch{return null;}
}
function positions(root,files,symbol){
 const items=[],seen=new Set(),term=symbol.toLowerCase();
 for(const [rel,info] of Object.entries(files)){
  if(rel.startsWith('/')||rel.includes('..')||rel.includes('\\')||/\r|\n/.test(rel))continue;
  const locations=Array.isArray(info.symbolLocations)?info.symbolLocations:[];
  for(const x of locations){
   if(typeof x.symbol!=='string'||x.symbol.toLowerCase()!==term||!Number.isSafeInteger(x.line)||x.line<1)continue;
   const signature=`${info.sha256||rel}:${info.size}:${x.symbol}:${x.line}`;
   if(seen.has(signature))continue;
   let st;try{st=fs.statSync(path.join(root,rel));}catch{continue;}
   if(!st.isFile()||st.size!==info.size||st.mtimeMs!==info.mtimeMs)continue;
   seen.add(signature);items.push({file:rel,line:x.line,...(x.character>0?{character:x.character}:{}),symbol:x.symbol});
  }
 }
 items.sort((a,b)=>a.file.localeCompare(b.file)||a.line-b.line);
 return items;
}
function lookup(root,symbol,{limit=8,detail='posicao',file=null,dir=null}={}){
 if(!DETAILS.includes(detail))throw Error('Detalhe inválido: use posicao, assinatura, corpo ou mapa');
 if(detail!=='mapa'&&(typeof symbol!=='string'||!/^[\p{L}_$][\p{L}\p{N}_$]{1,80}$/u.test(symbol)))throw Error('Símbolo inválido');
 root=path.resolve(root);
 if(!accessibleRoot(root))throw Error('Não é uma pasta de projeto');
 // Índice ausente (nenhum pedido anterior o construiu): construído agora, sob demanda e incremental
 // (teste real 23/11: sem isso a consulta respondia "Índice ausente"). Gravado por outra revisão do extrator:
 // reconstruído uma vez (as consultas seguintes já encontram a revisão atual e usam o índice como está).
 let db=readIndex(root);
 if(!db||db.version!==3||db.symbolScannerRevision!==SYMBOL_SCANNER_REVISION){try{db=ensureIndex(root,{maxAgeMs:0})||db;}catch{}}
 const files=db?.files||{};
 const note=db?'Índice local; resultado pode estar incompleto para símbolos que o indexador ainda não reconhece.':'Índice indisponível nesta pasta; use Grep ou Read.';
 if(detail==='mapa')return map(root,files,dir??file,note);
 let items=positions(root,files,symbol);
 if(detail==='posicao'){
  // Saída idêntica à 0.6.3 (compatibilidade).
  const out=items.map(({symbol:_,...x})=>x);
  return {symbol,matches:out.slice(0,Math.max(1,Math.min(12,limit))),total:out.length,
   lsp:'Quando houver LSP ativo, use goToDefinition/findReferences com arquivo, linha e coluna. Para ocorrência textual, use Grep.',note};
 }
 if(file){if(!safeRel(file))throw Error('Arquivo inválido');const f=file.replace(/\\/g,'/');items=items.filter(x=>x.file===f);}
 const described=[];
 for(const x of items.slice(0,Math.max(1,Math.min(12,limit)))){
  const lines=currentFile(root,x.file,files[x.file]);
  if(!lines||!(lines[x.line-1]||'').includes(x.symbol)){described.push({file:x.file,line:x.line,arquivoVerificado:false,motivo:'arquivo alterado desde a indexação ou nome fora da linha: use Read'});continue;}
  const b=blockOf(lines,x.line,x.file);
  const head=[];for(let i=(b?.start??x.line)-1;i<lines.length&&head.length<4;i++){head.push(lines[i].trim());if(i>=x.line-1&&/[{:;]\s*(?:\/\/.*|#.*)?$/.test(lines[i]))break;}
  described.push({file:x.file,line:b?.start??x.line,...(b?{endLine:b.end,fimDoBloco:b.metodo}:{endLine:null,
   fimDoBloco:BRACES.test(x.file)||/\.py$/i.test(x.file)?'não verificável pela heurística: use Read':'não determinado neste tipo de arquivo'}),
   assinatura:head.join(' ').slice(0,300),arquivoVerificado:true,_lines:lines,_block:b});
 }
 const clean=d=>{const {_lines,_block,...rest}=d;return rest;};
 const base={symbol,total:items.length,note};
 if(detail==='assinatura')return {...base,detail,matches:described.map(clean),
  leitura:'Para o corpo exato: detail="corpo" (com file= se houver mais de uma definição) ou Read com offset=linha e limit=fim-linha+1.'};
 // corpo
 // Várias definições (outros arquivos ou sobrecargas no mesmo arquivo): opções com intervalos, nunca uma escolha arbitrária.
 if(items.length>1)return {...base,detail,ambiguo:true,matches:described.map(clean),
  instrucao:file?'Várias definições neste arquivo (sobrecarga): leia a desejada com Read (offset=line, limit=endLine-line+1). Nenhuma foi escolhida automaticamente.'
   :'Várias definições com este nome: repita com file= de uma das opções ou leia o intervalo com Read. Nenhuma foi escolhida automaticamente.'};
 const d=described[0];
 if(!d)return {...base,detail,matches:[]};
 if(!d.arquivoVerificado||!d._block)return {...base,detail,matches:[clean(d)],instrucao:'Corpo não verificável: use Read no arquivo indicado.'};
 const n=d._block.end-d._block.start+1;
 const text=d._lines.slice(d._block.start-1,d._block.end).join('\n');
 if(n>MAX_BODY_LINES||text.length>MAX_BODY_CHARS)return {...base,detail,matches:[clean(d)],
  instrucao:`Bloco extenso (${n} linhas): use Read com offset=${d._block.start} e limit=${n} para o texto integral.`};
 return {...base,detail,file:d.file,startLine:d._block.start,endLine:d._block.end,fimDoBloco:d._block.metodo,
  conteudo:'Texto exato do arquivo atual (linhas startLine–endLine), sem alterações.',text};
}
function map(root,files,target,note){
 if(typeof target!=='string'||!target)throw Error('Informe path (arquivo ou pasta relativa ao projeto) para o mapa');
 const t=target.replace(/\\/g,'/').replace(/^\.\//,'').replace(/\/+$/,'')||'.';
 if(t!=='.'&&!safeRel(t))throw Error('Caminho inválido');
 const entries=Object.entries(files).filter(([rel])=>t==='.'||rel===t||rel.startsWith(t+'/')).sort(([a],[b])=>a.localeCompare(b));
 const out=[];let used=0,shown=0,omitted=0,stale=0;
 for(const [rel,info] of entries){
  if(PROTECTED.test(rel))continue;
  let st;try{st=fs.statSync(path.join(root,rel));}catch{stale++;continue;}
  if(st.mtimeMs!==info.mtimeMs||st.size!==info.size){stale++;continue;}
  const syms=(Array.isArray(info.symbolLocations)?info.symbolLocations:[]).map(x=>`${x.symbol}:${x.line}`);
  const line=`${rel}${syms.length?' — '+syms.join(', '):''}`;
  if(used+line.length>MAP_BUDGET){omitted++;continue;}
  out.push(line);used+=line.length;shown++;
 }
 return {path:t,detail:'mapa',arquivos:shown,omitidos:omitted,desatualizados:stale,parcial:omitted>0||stale>0,
  mapa:out,note:note+' Símbolos detectados por regras locais (sem análise semântica); formato "nome:linha".'};
}
function parseArgs(argv){
 const [root,symbol,...rest]=argv;const opts={};
 for(let i=0;i<rest.length;i+=2){const k=rest[i],v=rest[i+1];if(k==='--detail')opts.detail=v;else if(k==='--file')opts.file=v;else if(k==='--path')opts.dir=v;}
 return {root,symbol,opts};
}
if(require.main===module){try{const {root,symbol,opts}=parseArgs(process.argv.slice(2));console.log(JSON.stringify(lookup(root,symbol,opts)));}catch(error){console.error(error.message);process.exitCode=1;}}
module.exports={lookup,braceEnd,indentEnd,blockOf,DETAILS};
