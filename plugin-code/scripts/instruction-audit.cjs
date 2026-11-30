'use strict';
// Leitura estritamente local. Apenas caminhos relativos, contagens e hashes de conteúdo.
// Não apaga nem reescreve instruções do usuário.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const IGNORE=new Set(['.git','node_modules','.nexo','dist','build','out','.cache','.next','coverage','.venv','venv']);
const VALID=/^(CLAUDE\.md|MEMORY\.md|AGENTS\.md|SKILL\.md|[\w.-]+\.md)$/i;
const MAX_FILES=150,MAX_BYTES=128*1024;
function digest(content){return crypto.createHash('sha256').update(content).digest('hex').slice(0,16);}
function candidate(rel){
 const parts=rel.split('/');const base=parts.at(-1);
 return VALID.test(base)&&(parts.length===1||parts.includes('.claude')||parts.includes('rules')||parts.includes('skills')||parts.includes('agents')||base==='SKILL.md');
}
function audit(root,{maxFiles=MAX_FILES}={}){
 const dir=path.resolve(root);if(!fs.statSync(dir).isDirectory())throw Error('Projeto inválido');
 const out=[],queue=[{dir,depth:0}];let skipped=0,limited=false;
 while(queue.length){
  const current=queue.shift();if(current.depth>5)continue;
  let entries;try{entries=fs.readdirSync(current.dir,{withFileTypes:true});}catch{continue;}
  entries.sort((a,b)=>a.name.localeCompare(b.name));
  for(const entry of entries){
   if(entry.isSymbolicLink())continue;
   const full=path.join(current.dir,entry.name),rel=path.relative(dir,full).replace(/\\/g,'/');
   if(entry.isDirectory()){if(!IGNORE.has(entry.name)&&current.depth<5)queue.push({dir:full,depth:current.depth+1});continue;}
   if(!entry.isFile()||!candidate(rel))continue;
   if(out.length>=Math.min(maxFiles,MAX_FILES)){limited=true;break;}
   let st;try{st=fs.statSync(full);}catch{continue;}
   if(st.size>MAX_BYTES){skipped++;continue;}
   const content=fs.readFileSync(full,'utf8');
   const lines=content.split(/\r?\n/);
   const nonEmpty=lines.filter(x=>x.trim()).length;
   out.push({file:rel,lines:lines.length,nonEmpty,bytes:Buffer.byteLength(content),estimatedTextTokens:Math.ceil([...content].length/4),hash:digest(content),tags:[]});
  }
  if(limited)break;
 }
 const grouped=new Map();for(const file of out){const group=grouped.get(file.hash)||[];group.push(file.file);grouped.set(file.hash,group);}
 const duplicates=[...grouped.values()].filter(x=>x.length>1);
 const warnings=[];
 for(const x of out){
  if(x.file.toLowerCase().endsWith('claude.md')&&x.lines>200)warnings.push({type:'large-claude-md',file:x.file,lines:x.lines,description:'Verifique se instruções frequentes podem ser resumidas sem perder regras essenciais.'});
  if(x.nonEmpty>0&&x.estimatedTextTokens>4000)warnings.push({type:'large-instructions',file:x.file,estimatedTextTokens:x.estimatedTextTokens,description:'Arquivo possivelmente grande para inclusão repetida no contexto.'});
 }
 for(const group of duplicates)warnings.push({type:'duplicate-content',files:group,description:'Arquivos idênticos detectados; avalie a necessidade das cópias antes de qualquer exclusão.'});
 return {root:dir,files:out,scanned:out.length,skipped,limited,duplicates,warnings,totalEstimatedTextTokens:out.reduce((s,x)=>s+x.estimatedTextTokens,0),
  note:'Estimativa heurística do texto armazenado, não tokens enviados ao modelo. Nenhum arquivo foi alterado.'};
}
function runCli(){try{const result=audit(process.argv[2]||process.cwd());process.stdout.write(JSON.stringify(result)+'\n');}catch(e){console.error(e.message);process.exitCode=1;}}
if(require.main===module)runCli();
module.exports={audit,candidate};
