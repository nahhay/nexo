// Operações locais rápidas dentro do Mod. Nenhuma chamada ao modelo ou à rede.
// O cache atua APÓS as permissões (tool.run), nunca em tool.call.
const SOURCE = /\.(?:java|kt|js|cjs|mjs|jsx|ts|tsx|py|go|rs|html|css|sql|json|md|xml|yaml|yml)$/i;
const SENSITIVE = /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|\.git|\.ssh|secrets?|credentials?|id_rsa|id_ed25519|node_modules)(?:$|[\\/])/i;
const MAX_ENTRIES = 24;
const MAX_BYTES = 96 * 1024;
const MAX_FILE_BYTES = 64 * 1024;
const MAX_AGE_MS = 90_000;

export function sourceRead(e) {
  if (e?.tool !== 'Read') return null;
  const file = e.file_path ?? e.path;
  if (typeof file !== 'string' || !file || file.length > 4096 || !SOURCE.test(file) || SENSITIVE.test(file)) return null;
  if (!(file.startsWith('/') && !file.startsWith('//')) && !/^[a-z]:[\\/]/i.test(file)) return null;
  if (/[\\/](?:\.\.|\.)(?:[\\/]|$)/.test(file)) return null;
  if (e.offset !== undefined && (!Number.isSafeInteger(e.offset) || e.offset < 0)) return null;
  if (e.limit !== undefined && (!Number.isSafeInteger(e.limit) || e.limit <= 0)) return null;
  if (e.pages !== undefined || e.page !== undefined) return null;
  return {file, key: JSON.stringify([file,e.offset ?? null,e.limit ?? null])};
}

// Claude Code Mods 2.1.330: $.fs.stat() fornece kind,size,mtimeMs,isLink e realPath
// (com resolve:true). NÃO fornece ctimeMs, ino ou mode. Um fingerprint só com
// size+mtime pode ficar obsoleto após substituições ou edições de mesmo tamanho.
// Portanto, cache só pode existir quando o conteúdo foi conferido por SHA-256.
export function fingerprint(stat, digest) {
  if (stat?.kind !== 'file' || stat.isLink !== false ||
      !Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > MAX_FILE_BYTES ||
      !Number.isFinite(stat.mtimeMs) || stat.mtimeMs <= 0 ||
      typeof stat.realPath !== 'string' || !stat.realPath ||
      typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return null;
  return JSON.stringify([stat.realPath,stat.size,stat.mtimeMs,digest]);
}

// Checagem do conteúdo (e não só dos metadados) antes de cada cache hit.
// Leitura local é necessária: esta otimização elimina uma execução Read, mas
// NÃO elimina I/O de verificação e não prova economia líquida de tempo/tokens.
export async function verifiedSnapshot($, file) {
  try {
    const before = await $.fs.stat(file,{resolve:true});
    if(before?.kind !== 'file' || before.isLink !== false ||
       !Number.isSafeInteger(before.size) || before.size < 0 || before.size > MAX_FILE_BYTES ||
       !Number.isFinite(before.mtimeMs) || before.mtimeMs <= 0 ||
       typeof before.realPath !== 'string' || !before.realPath)return null;
    const content = await $.fs.read(file);
    if(typeof content !== 'string' || content.includes('\0') || content.includes('\uFFFD'))return null;
    const bytes = new TextEncoder().encode(content);
    if(bytes.byteLength !== before.size)return null;
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hash = Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
    const after = await $.fs.stat(file,{resolve:true});
    if(before.kind!==after?.kind || before.isLink!==after.isLink || before.size!==after.size ||
       before.mtimeMs!==after.mtimeMs || before.realPath!==after.realPath)return null;
    return {stat:after,digest:hash};
  }catch{return null;}
}

export function safeToolResult(value) {
  if (!value || typeof value !== 'object' || value.deny || value.isError || !Object.prototype.hasOwnProperty.call(value,'result')) return false;
  try {const serialized=JSON.stringify(value);return serialized.length > 0 && serialized.length <= MAX_BYTES && !serialized.includes('"isError":true');}
  catch {return false;}
}

export function createNativeEngine({now=()=>Date.now()}={}) {
  const entries=new Map();
  const stats={hits:0,misses:0,invalidated:0,skipped:0};
  function clear(){if(entries.size){stats.invalidated+=entries.size;entries.clear();}}
  function probe(e,stat,{enabled=false,digest=null}={}) {
    const read=sourceRead(e);
    if(!enabled || !read)return {eligible:false};
    const fp=fingerprint(stat,digest);
    if(!fp){stats.skipped++;return {eligible:false};}
    const cached=entries.get(read.key);
    if(cached && cached.fp===fp && now()-cached.at<=MAX_AGE_MS){
      entries.delete(read.key);entries.set(read.key,cached);stats.hits++;
      return {eligible:true,hit:true,result:JSON.parse(cached.payload),fp};
    }
    if(cached){entries.delete(read.key);stats.invalidated++;}
    stats.misses++;
    return {eligible:true,hit:false,fp};
  }
  function remember(e,before,result,after,{digest=null}={}){
    const read=sourceRead(e);
    if(!read || !before || before!==fingerprint(after,digest) || !safeToolResult(result))return false;
    try {
      entries.set(read.key,{fp:before,at:now(),payload:JSON.stringify(result)});
      while(entries.size>MAX_ENTRIES)entries.delete(entries.keys().next().value);
      return true;
    }catch{return false;}
  }
  return {probe,remember,clear,stats};
}

export function semanticHint(e,{available=false,enabled=true}={}) {
  if(!available||!enabled||e?.tool!=='Grep')return null;
  const p=String(e.pattern??'');
  if(!/^[A-Za-z_$][\w$]{2,60}$/.test(p) || e.multiline || e.output_mode==='content' || e['-C'] || e['-A'] || e['-B'])return null;
  return 'Nexo: quando a intenção for localizar definição ou referências de símbolo, prefira LSP (goToDefinition/findReferences). Para correspondência textual literal, mantenha Grep.';
}
