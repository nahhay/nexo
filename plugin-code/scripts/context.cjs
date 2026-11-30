'use strict';
// Nexo context selector: local, deterministic, names/symbols only. No API calls, no source-text persistence.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {extractSymbols}=require('./symbol-extract.cjs');
// 3 (0.6.6, correção Java): métodos com parâmetros em várias linhas; return/throw new não são definições.
const SYMBOL_SCANNER_REVISION=3;
const IGNORED=new Set(['node_modules','.git','.next','dist','build','target','.idea','.venv','venv','coverage','.nexo','vendor','.gradle','out','bin','.cache']);
const ALLOW=/\.(java|kt|js|cjs|mjs|jsx|ts|tsx|py|go|rs|html|css|sql|json|md|xml|yaml|yml|toml|gradle|properties)$/i;
const PROTECTED=/(^|\/)(?:\.env(?:\..*)?|credentials(?:\..*)?|secrets?(?:\..*)?|id_rsa|id_ed25519|\.npmrc|\.pypirc|service[-_]?account(?:\..*)?)$/i;
const PROJECT_MARKERS=['pom.xml','build.gradle','build.gradle.kts','settings.gradle','package.json','Cargo.toml','go.mod','pyproject.toml','README.md','.git','src'];
const STOP=new Set('a o e é em de da do das dos que qual quero preciso pra para por com um uma uns umas isso este esta esse essa no na nos nas os as ao aos meu minha meus minhas the in on of an and to with for from this that how can please should want need fix make add change update create implement find read project code file files projeto sistema arquivo arquivos codigo código classe classes método metodo métodos metodos uma teste testes test tests onde buscar encontrar corrigir revisar faça faca implemente preciso quero muito nexo'.normalize('NFD').replace(/[\u0300-\u036f]/g,'').split(/\s+/));
const RELATED={
  compress:['compress','compression','compact','compactacao','compactar','compressor'],compact:['compact','compress','compression'],
  valid:['valid','validation','validator','validacao','validate'],cadastro:['cadastr','cliente','customer','register'],
  cliente:['cliente','client','customer'],teste:['test','tests','teste','testing'],testes:['test','tests','teste'],
  erro:['error','errors','erro','exception','fail'],log:['log','logs','logging'],
  depend:['depend','dependencies','pom','gradle','package'],
  document:['readme','docs','documentation','document'],
  banco:['sql','repository','repositorio','database','postgres'],
  api:['api','controller','endpoint','router'],segur:['security','auth','valid','permission'],
  indice:['index','indice','indexacao','search'],index:['index','indice','search']
};
function clean(s){return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();}
function tokens(s){return clean(String(s||'').replace(/([a-z])([A-Z])/g,'$1 $2')).split(/[^a-z0-9]+/).filter(w=>w.length>=3 && w.length<=48 && !STOP.has(w)).slice(0,75);}
function extensions(prompt){
 // Exclude explicit negative instructions from relevance ranking (e.g. "não instale dependências").
 const positive=String(prompt).replace(/\b(?:nao|não|sem|never|do not|don't|evite)\s+(?:\w+\s+){0,2}?(?:instalar|instale|install|modificar|alterar|executar|execute|rodar|run)\s+[^,.;\n]{0,75}/gi,' ');
 const words=new Set(tokens(positive));const out=new Set(words);
 for(const w of words){for(const [stem,alts] of Object.entries(RELATED)){if(w.includes(stem)||alts.some(a=>w===a)){for(const a of alts)out.add(a);}}}
 return [...out].filter(w=>w.length>=3).slice(0,90);
}
function codeTask(prompt){
 if(typeof prompt!=='string'||prompt.length<12||prompt.length>60000)return false;
 const p=clean(prompt);
 if(/\b(?:localize|localizar|encontre|encontrar|locate)\b/.test(p)&&/[a-z][A-Z]/.test(prompt))return true;
 return /\b(java|javascript|typescript|python|maven|gradle|sql|frontend|backend|api|teste|testes|bug|erro|error|exception|funcao|function|classe|class|codigo|code|script|compila|compilar|dependencia|dependencias|repositorio|repository|arquivo|arquivos|projeto|project|compressor|validacao|otimizacao|indexacao|indexar|modulo|modulos)\b/.test(p)||/\b[a-z\w-]+\.(?:java|js|ts|py|md|xml|json)\b/.test(p);
}
function isProject(root){try{return fs.statSync(root).isDirectory() && PROJECT_MARKERS.some(name=>fs.existsSync(path.join(root,name)));}catch{return false;}}
function accessibleRoot(root){const abs=path.resolve(root);const norm=clean(abs.replace(/\\/g,'/'));
 if(/(?:^|\/)windows(?:\/|$)/.test(norm) || /(?:^|\/)program files(?:\/|$)/.test(norm))return false;
 if(path.parse(abs).root===abs)return false;
 return isProject(abs);
}
// .gitignore da raiz, em subconjunto CONSERVADOR: nomes (dist/, /gerado/, tmp), extensões (*.min.js) e
// caminhos sem curinga (public/build/). Qualquer negação (!) ou curinga complexo desliga o filtro
// inteiro ou aquela linha: na dúvida, indexa como antes. Só exclui; nunca inclui o que já era ignorado.
function gitignoreFilter(root){
 let text;try{const p=path.join(root,'.gitignore');if(fs.statSync(p).size>65536)return null;text=fs.readFileSync(p,'utf8');}catch{return null;}
 const names=new Set(),rootNames=new Set(),exts=new Set(),prefixes=[];
 for(let line of text.split(/\r?\n/)){
  line=line.trim();if(!line||line.startsWith('#'))continue;
  if(line.startsWith('!'))return null;// negação: semântica completa não suportada → sem filtro
  const dirOnly=line.endsWith('/');line=line.replace(/\/+$/,'');
  const ext=/^\*(\.[\w.-]+)$/.exec(line);if(ext){exts.add(ext[1].toLowerCase());continue;}
  if(/[*?[\]\\]/.test(line)||!line)continue;// curingas complexos: linha ignorada
  const anchored=line.startsWith('/');line=line.replace(/^\/+/,'');
  if(line.includes('/'))prefixes.push({p:line,dirOnly});else (anchored?rootNames:names).add(line);
 }
 if(!names.size&&!rootNames.size&&!exts.size&&!prefixes.length)return null;
 return (rel,isDir)=>{
  const parts=rel.split('/'),base=parts.at(-1);
  if(names.has(base)||(parts.length===1&&rootNames.has(base)))return true;
  if(!isDir){const dot=base.indexOf('.',1);if(dot>0){for(const e of exts)if(base.toLowerCase().endsWith(e))return true;}}
  for(const x of prefixes)if(rel===x.p?(isDir||!x.dirOnly):rel.startsWith(x.p+'/'))return true;
  return false;
 };
}
function walk(root,visit,{maxFiles=4000}={}){
 const queue=[root];let seen=0;let limited=false;
 const ignored=gitignoreFilter(root);
 const rel=p=>path.relative(root,p).replace(/\\/g,'/');
 while(queue.length && seen<maxFiles){
  const folder=queue.shift();let entries=[];
  try{entries=fs.readdirSync(folder,{withFileTypes:true});}catch{continue;}
  for(const e of entries){if(e.isSymbolicLink())continue;
   const full=path.join(folder,e.name);
   if(e.isDirectory()){if(!IGNORED.has(e.name)&&!(ignored&&ignored(rel(full),true)))queue.push(full);}
   else if(e.isFile()){if(ignored&&ignored(rel(full),false))continue;seen++;visit(full);if(seen>=maxFiles){limited=true;break;}}
  }
 }
 return {seen,limited};
}
function readIndex(root){try{const v=JSON.parse(fs.readFileSync(path.join(root,'.nexo','index.json'),'utf8'));return v&&typeof v.files==='object'&&!Array.isArray(v.files)?v:null;}catch{return null;}}
function buildIndex(root,{maxFiles=4000}={}){
 root=path.resolve(root);if(!accessibleRoot(root))throw Error('Selecione uma pasta de projeto com pom.xml, package.json, src ou README.md; pastas de sistema não são analisadas.');
 const stored=readIndex(root)||{files:{}};const previous=stored.files||{};const files={};let updated=0,unchanged=0,skipped=0;
 const info=walk(root,file=>{
  const rel=path.relative(root,file).replace(/\\/g,'/');
  if(!ALLOW.test(rel)||PROTECTED.test(rel)){skipped++;return;}
  let stat;try{stat=fs.statSync(file);}catch{skipped++;return;}
  if(stat.size>400000){skipped++;return;}
  const prev=previous[rel];
  if(stored.symbolScannerRevision===SYMBOL_SCANNER_REVISION && prev && prev.mtimeMs===stat.mtimeMs && prev.size===stat.size && (prev.ctimeMs===undefined || prev.ctimeMs===stat.ctimeMs) && Array.isArray(prev.symbolLocations)){files[rel]={...prev,symbolsNorm:(prev.symbols||[]).map(clean)};unchanged++;return;}
  try{const txt=fs.readFileSync(file,'utf8');const symbolLocations=extractSymbols(txt,rel);const symbols=symbolLocations.map(x=>x.symbol);
   files[rel]={mtimeMs:stat.mtimeMs,ctimeMs:stat.ctimeMs,size:stat.size,sha256:crypto.createHash('sha256').update(txt).digest('hex').slice(0,16),symbols,symbolLocations,symbolsNorm:symbols.map(clean)};updated++;
  }catch{skipped++;}
 },{maxFiles});
 const folder=path.join(root,'.nexo');fs.mkdirSync(folder,{recursive:true,mode:0o700});
 // Avoid rewriting an unchanged index on every prompt.
 if(updated===0&&Object.keys(previous).length===Object.keys(files).length&&Object.keys(files).every(k=>Object.hasOwn(previous,k))&&stored.version===3&&stored.symbolScannerRevision===SYMBOL_SCANNER_REVISION){
  // Hooks run in new processes. Persist the *scan* time so each prompt does not walk 4000 files.
  const checked={...stored,checkedAt:new Date().toISOString()};
  const temporary=path.join(folder,`index.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try{fs.writeFileSync(temporary,JSON.stringify(checked),{mode:0o600});fs.renameSync(temporary,path.join(folder,'index.json'));}
  finally{try{fs.rmSync(temporary,{force:true});}catch{}}
  return {root,total:Object.keys(files).length,updated,unchanged,skipped,limited:info.limited,indexPath:path.join(folder,'index.json'),note:'Índice inalterado; horário da verificação atualizado.'};
 }
 const now=new Date().toISOString();const payload={version:3,symbolScannerRevision:SYMBOL_SCANNER_REVISION,updatedAt:now,checkedAt:now,files};const temp=path.join(folder,`index.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
 try{fs.writeFileSync(temp,JSON.stringify(payload),{mode:0o600});fs.renameSync(temp,path.join(folder,'index.json'));}finally{try{fs.rmSync(temp,{force:true});}catch{}}
 return {root,total:Object.keys(files).length,updated,unchanged,skipped,limited:info.limited,indexPath:path.join(folder,'index.json'),note:'Metadados e nomes de símbolos; sem conteúdo-fonte. Não mede consumo real de tokens.'};
}
const recentChecks=new Map();
function ensureIndex(root,{maxAgeMs=120000}={}){
 root=path.resolve(root);if(!accessibleRoot(root))return null;
 const old=readIndex(root);const fresh=old&&old.version===3&&old.symbolScannerRevision===SYMBOL_SCANNER_REVISION&&maxAgeMs>0&&Date.now()-Date.parse(old.checkedAt||old.updatedAt||0)<maxAgeMs;
 if(fresh || (maxAgeMs>0&&old&&Date.now()-(recentChecks.get(root)||0)<maxAgeMs))return old;
 try{const result=buildIndex(root);if(result.updated===0 && result.note.startsWith('Índice inalterado')){
   // Keep a small, process-local periodic scan interval without rewriting unchanged indexes.
   recentChecks.set(root,Date.now());return readIndex(root);
  }return readIndex(root);}catch{return old;}
}
function matchContext(root,prompt,{top=6,refresh=false}={}){
 if(!codeTask(prompt))return {root,reason:'Pedido sem necessidade detectável de busca no código',matches:[],scanned:0};
 const db=refresh===true?ensureIndex(root,{maxAgeMs:0}):refresh==='periodic'?ensureIndex(root):readIndex(root);if(!db)return {root,reason:'Índice não encontrado ou projeto não identificado',matches:[],scanned:0};
 const words=extensions(prompt);if(words.length===0)return {root,reason:'Sem termos relevantes',matches:[],scanned:0};
 const p=clean(prompt);const wantsTests=/\b(test|tests|teste|testes|coverage|cobertura)\b/.test(p);
 const wantsDocs=/\b(doc|docs|document|readme|documentacao)\b/.test(p);
 const scored=[];
 // Rank exclusively from cached index metadata. Touch the disk only for finalists.
 // This avoids statSync for thousands of irrelevant files on every prompt.
 for(const [rel,data] of Object.entries(db.files||{})){
  if(PROTECTED.test(rel)||rel.startsWith('/')||rel.includes('..')||rel.includes('\\')||/[\r\n]/.test(rel))continue;
  const norm=clean(rel);const basename=norm.split('/').at(-1).replace(/\.[^.]+$/,'');
  const syms=data.symbolsNorm|| (data.symbols||[]).map(clean);const exact=new Set(syms);
  const folders=norm.split('/').slice(0,-1);const basenameParts=basename.split(/[.\-_]/);
  let score=0;const evidence=[];let matchingSymbol=null;
  for(const word of words){
   if(exact.has(word)){score+=9;evidence.push('símbolo '+word);matchingSymbol ||= word;continue;}
   if(syms.some(s=>s.includes(word))){score+=5;evidence.push('símbolo ~'+word);matchingSymbol ||= word;continue;}
   if(basename===word||basenameParts.includes(word)){score+=7;evidence.push('arquivo '+word);continue;}
   if(basename.includes(word)){score+=4;evidence.push('nome ~'+word);continue;}
   if(folders.includes(word)){score+=2;evidence.push('pasta '+word);}
  }
  const isTest=/(^|\/)(?:tests?|__tests__)(\/|$)|(?:test|spec)\.[a-z]+$|(?:test|tests)\.[^.]+$/i.test(rel);
  if(score>0 && isTest && wantsTests){score+=3;evidence.push('testes');}
  if(score>0 && /(^|\/)docs?\//i.test(rel) && !wantsDocs)score*=.55;
  if(score>0 && /README\.md$/i.test(rel)&&!wantsDocs)score*=.45;
  if(score>=4){const location=matchingSymbol&&(data.symbolLocations||[]).find(x=>clean(x.symbol).includes(matchingSymbol));
   scored.push({file:rel,score:Math.round(score),why:[...new Set(evidence)].slice(0,3).join(', '),...(location?{line:location.line}:{})});}
 }
 scored.sort((a,b)=>b.score-a.score||a.file.localeCompare(b.file));
 const unique=[];const fingerprints=new Set();const limit=Math.min(8,Math.max(1,top));
 for(const candidate of scored){
  const meta=db.files[candidate.file];
  // Validate only an actually relevant candidate; do not suggest stale or missing files.
  try{const stat=fs.statSync(path.join(root,candidate.file));if(stat.mtimeMs!==meta.mtimeMs||stat.size!==meta.size)continue;}catch{continue;}
  const signature=meta?.sha256 && meta?.size!=null ? `${meta.sha256}:${meta.size}` : candidate.file;
  if(fingerprints.has(signature))continue;
  fingerprints.add(signature);unique.push(candidate);
  if(unique.length>=limit)break;
 }
 const result=unique.slice(0,Math.min(8,Math.max(1,top)));
 // If all matches are weak, add nothing to the agent's context.
 return {root,scanned:Object.keys(db.files||{}).length,matches:result,reason:result.length?'Possíveis arquivos relevantes; verificar antes de editar':'Sem correspondências confiáveis',indexAgeSeconds:Math.round((Date.now()-Date.parse(db.updatedAt||0))/1000)};
}
// ---------------------------------------------------------------------------
// Localização ESTRITA (usada pelo hook UserPromptSubmit): só identificadores
// que o próprio usuário escreveu (PascalCase, camelCase, snake_case ou nome de
// arquivo com extensão) e que casam EXATAMENTE com um símbolo ou nome de arquivo
// do índice. Palavras genéricas nunca geram sugestão. Ambíguo => silêncio.
// ---------------------------------------------------------------------------
const IDENT=[/\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+\b/g,/\b[a-z][a-z0-9]+(?:[A-Z][a-z0-9]*)+\b/g,/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g,/\b[\w-]+\.(?:java|kt|js|cjs|mjs|jsx|ts|tsx|py|go|rs|sql|xml|ya?ml|json|gradle|properties|toml|html|css)\b/g];
function identifiers(prompt){
 const text=String(prompt||'').slice(0,20000).replace(/https?:\/\/\S+/g,' ');
 const out=new Set();
 for(const re of IDENT)for(const m of text.matchAll(re)){const v=m[0];if(v.length>=5&&v.length<=80)out.add(v);if(out.size>=8)break;}
 return [...out];
}
function locateIdentifiers(root,prompt,{maxFiles=3,maxPerIdentifier=4,missRefreshMs=15000}={}){
 const ids=identifiers(prompt);if(!ids.length)return {ids,matches:[],reason:'sem identificadores explícitos'};
 let db=ensureIndex(root);if(!db)return {ids,matches:[],reason:'índice indisponível'};
 const lookup=db=>{
  const byId=new Map(ids.map(id=>[id,[]]));
  for(const [rel,data] of Object.entries(db.files||{})){
   if(PROTECTED.test(rel)||rel.startsWith('/')||rel.includes('..')||rel.includes('\\')||/[\r\n]/.test(rel))continue;
   const base=rel.split('/').at(-1);const stem=clean(base.replace(/\.[^.]+$/,''));
   const syms=new Set(data.symbolsNorm||(data.symbols||[]).map(clean));
   for(const id of ids){
    const c=clean(id);
    if(c===clean(base)||c===stem){byId.get(id).push({file:rel,why:'arquivo '+id});continue;}
    if(syms.has(c)){const loc=(data.symbolLocations||[]).find(x=>clean(x.symbol)===c);byId.get(id).push({file:rel,why:'símbolo '+id,...(loc?{line:loc.line}:{})});}
   }
  }
  return byId;
 };
 let byId=lookup(db);
 // F08: identificador ausente pode ser arquivo recém-criado. Reindexa (incremental)
 // apenas nesse caso e no máximo a cada `missRefreshMs`.
 const missing=[...byId.values()].some(v=>!v.length);
 if(missing&&Date.now()-Date.parse(db.checkedAt||db.updatedAt||0)>missRefreshMs){const fresh=ensureIndex(root,{maxAgeMs:1});if(fresh){db=fresh;byId=lookup(db);}}
 const matches=[];const seen=new Set();const flat=clean(String(prompt)).replace(/\\/g,'/');
 for(const [,list] of byId){
  if(!list.length||list.length>maxPerIdentifier)continue; // ambíguo: o Grep do agente é melhor
  for(const m of list){
   if(seen.has(m.file))continue;
   if(flat.includes(clean(m.file)))continue; // caminho já está no pedido: sugestão redundante
   const meta=db.files[m.file];
   try{const st=fs.statSync(path.join(root,m.file));if(st.mtimeMs!==meta.mtimeMs||st.size!==meta.size)continue;}catch{continue;}
   seen.add(m.file);matches.push(m);if(matches.length>=maxFiles)break;
  }
  if(matches.length>=maxFiles)break;
 }
 return {ids,matches,reason:matches.length?'localização exata no índice':'sem correspondência exata e inequívoca'};
}
module.exports={buildIndex,ensureIndex,matchContext,codeTask,accessibleRoot,readIndex,identifiers,locateIdentifiers,SYMBOL_SCANNER_REVISION};
