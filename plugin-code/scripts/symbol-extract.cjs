'use strict';
// Extrai somente nomes e posições. Não executa nem interpreta o código-fonte.
// Regex conservadoras: fontes complexas devem usar o servidor LSP oficial.
// Java/Kotlin: comentários e strings viram espaços (mesmo comprimento, posições preservadas) antes das regras.
// JS/TS ficam sem máscara: template literal de várias linhas com "/*" abriria um falso comentário e esconderia
// o resto do arquivo. Em todas: a assinatura de método pode seguir por até 15 linhas (parênteses balanceados,
// estilo Spring) e palavras de execução antes do nome (return/throw/new/else...) não são tipo de retorno.
// Na dúvida (parênteses sem fechar, sem "{", ";" ou "=>" logo depois), não indexa.
const METHOD_EXTS=new Set(['java','kt','ts','tsx','js','jsx','cjs','mjs']);
const MASK_EXTS=new Set(['java','kt']);
const METHOD_START=/^\s*(?:(?:public|private|protected|static|final|abstract|synchronized|native|override|async|export|default|open|internal|suspend)\s+)*(?:<[^>]+>\s*)?((?:[\w$.,<>?\[\]]+\s+)+)([A-Za-z_$][\w$]*)\s*\(/d;
const NOT_A_TYPE=new Set(['return','throw','new','else','case','yield','await','assert','do','goto','typeof','instanceof','delete','in','of']);
const MAX_SIGNATURE_LINES=15;
// Uma passada por arquivo; estado entre linhas: comentário de bloco e text block Java (""").
// Salta direto ao próximo caractere relevante (/ " ' `); linha sem nenhum deles volta como está.
const SPECIAL=/[\/"'`]/g;
function maskCode(lines){
 let block=false,textBlock=false;
 return lines.map(line=>{
  if(!block&&!textBlock&&!/[\/"'`]/.test(line))return line;
  let out='',k=0;
  while(k<line.length){
   if(block||textBlock){
    const close=block?'*/':'"""',e=line.indexOf(close,k);
    if(e<0){out+=' '.repeat(line.length-k);break;}
    out+=' '.repeat(e+close.length-k);k=e+close.length;block=textBlock=false;continue;
   }
   SPECIAL.lastIndex=k;const s=SPECIAL.exec(line);
   if(!s){out+=line.slice(k);break;}
   out+=line.slice(k,s.index);k=s.index;
   const c=line[k],n=line[k+1];
   if(c==='/'){
    if(n==='/'){out+=' '.repeat(line.length-k);break;}
    if(n==='*'){block=true;out+='  ';k+=2;continue;}
    out+=c;k++;continue;
   }
   if(line.startsWith('"""',k)){textBlock=true;out+='   ';k+=3;continue;}
   // string de uma linha: até a aspa de fechamento ou o fim da linha
   let j=k+1;while(j<line.length&&line[j]!==c){if(line[j]==='\\')j++;j++;}
   const end=Math.min(j,line.length);out+=c+' '.repeat(end-k-1)+(j<line.length?c:'');k=j+1;
  }
  return out;
 });
}
// Fim da lista de parâmetros a partir do "(" em code[i][col]; null se não fechar no limite.
function closeParen(code,i,col){
 let depth=0;
 for(let l=i;l<code.length&&l<i+MAX_SIGNATURE_LINES;l++){
  for(let k=l===i?col:0;k<code[l].length;k++){const c=code[l][k];
   if(c==='(')depth++;else if(c===')'&&--depth===0)return {line:l,col:k};
  }
 }
 return null;
}
function methodAt(code,i){
 const m=METHOD_START.exec(code[i]);if(!m)return null;
 const name=m[2];
 if(/^(?:if|while|switch|for|catch|return|throw|new|super|this)$/.test(name))return null;
 if(m[1].trim().split(/\s+/).some(w=>NOT_A_TYPE.has(w)))return null;
 const close=closeParen(code,i,m.indices[0][1]-1);if(!close)return null;
 // Depois do ")": throws opcional e então "{", ";" ou "=>" (na mesma linha ou nas duas seguintes).
 let tail=code[close.line].slice(close.col+1),l=close.line;
 while(/^\s*(?:throws\b[^{;]*)?$/.test(tail)&&l<close.line+2&&l+1<code.length){l++;tail+=' '+code[l];}
 if(!/^\s*(?:throws\s+[\w$., <>]+?\s*)?(?:\{|;|=>)/.test(tail))return null;
 return {name,position:m.indices[2][0]};
}
function extractSymbols(text,rel='',{max=120}={}){
 if(typeof text!=='string')return [];
 const ext=(rel.split('.').at(-1)||'').toLowerCase();
 const lines=text.split(/\r?\n/),out=[],seen=new Set();
 const methods=METHOD_EXTS.has(ext),code=MASK_EXTS.has(ext)?maskCode(lines):lines;
 const valid=/^[A-Za-z_$][\w$]{0,90}$/;
 function add(name,lineNo,line,at){
  if(!valid.test(name)||out.length>=max)return;
  const position=at??line.indexOf(name);if(position<0)return;
  const key=`${lineNo}:${name}`;if(seen.has(key))return;seen.add(key);
  out.push({symbol:name,line:lineNo,character:position+1});
 }
 for(let i=0;i<lines.length&&out.length<max;i++){
  const line=code[i],trim=lines[i].trim();
  if(!trim||!line.trim()||/^(?:\/\/|\*|#(?!\[)|--|<!--)/.test(trim))continue;
  const type=line.match(/^\s*(?:(?:export|default|public|private|protected|static|final|abstract|sealed|internal|open|data|partial|override|async)\s+)*(?:class|interface|enum|record|type|function|def|const|let|var|trait|struct|mod)\s+([A-Za-z_$][\w$]*)/);
  if(type)add(type[1],i+1,line);
  if(methods){
   // Métodos Java/Kotlin/TS que tenham um tipo de retorno e corpo (assinatura em uma ou várias linhas).
   const method=methodAt(code,i);
   if(method)add(method.name,i+1,line,method.position);
   // Arrow functions atribuídas são navegáveis como símbolos.
   const arrow=line.match(/^\s*(?:(?:export|default|const|let|var|public|private|static|readonly)\s+)*([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/);
   if(arrow)add(arrow[1],i+1,line);
  }
  if(ext==='py'){
   const p=line.match(/^\s*(?:async\s+)?def\s+([A-Za-z_$][\w$]*)\s*\(/);
   if(p)add(p[1],i+1,line);
  }
  if(ext==='go'){
   const g=line.match(/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]*)\s*\(/);
   if(g)add(g[1],i+1,line);
  }
  if(ext==='rs'){
   const r=line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_$][\w$]*)\s*\(/);
   if(r)add(r[1],i+1,line);
  }
 }
 return out;
}
module.exports={extractSymbols};
