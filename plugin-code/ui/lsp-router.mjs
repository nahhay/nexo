// Roteamento semântico conservador. Nunca substitui uma pesquisa textual por LSP.
export const NAV_OPERATIONS = Object.freeze(['definition','references','hover','implementation']);
const LSP_OPERATIONS = Object.freeze({definition:'goToDefinition',references:'findReferences',hover:'hover',implementation:'goToImplementation'});
const SOURCE_EXT = /\.(?:java|kt|ts|tsx|js|jsx|py|go|rs|cs|cpp|cc|c|h|hpp)$/i;

export function hasLspTool(tools) {
  return Array.isArray(tools) && tools.some(x => {
    const name = typeof x === 'string' ? x : x?.name;
    return name === 'LSP';
  });
}
export function validSymbol(symbol) {
  return typeof symbol === 'string' && symbol.length <= 80 && /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(symbol);
}
export function validCandidate(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  const file=candidate.file;
  return typeof file==='string' && !file.split(/[\\/]/).some(seg=>seg==='.'||seg==='..') && SOURCE_EXT.test(file) && file.length<=4096 && !/[\r\n\0]/.test(file) &&
    !/(?:^|[\\/])(?:\.\.?(?:[\\/]|$)|\.env(?:\.[^\\/]*)?|\.ssh|secrets?|credentials?)(?:[\\/]|$)/i.test(file) &&
    Number.isSafeInteger(candidate.line) && candidate.line>0 && candidate.line<=1000000 &&
    (candidate.character===undefined || (Number.isSafeInteger(candidate.character) && candidate.character>=1 && candidate.character<=100000));
}
export function planNavigation({symbol,operation='definition',candidate,lspAvailable=false,lspEnabled=true}={}) {
  if(!validSymbol(symbol)) return {route:'reject',reason:'Nome de símbolo inválido'};
  if(!NAV_OPERATIONS.includes(operation))return {route:'reject',reason:'Operação semântica desconhecida'};
  if(!validCandidate(candidate))return {route:'index',reason:'Posição de símbolo não verificada pelo índice local'};
  if(!lspAvailable || !lspEnabled)return {route:'index',reason:'Servidor LSP não confirmado ou desativado'};
  // Algumas operações exigem arquivo e posição concretos: não inventar coordenadas.
  return {route:'lsp',args:{operation:LSP_OPERATIONS[operation],filePath:candidate.file,line:candidate.line,character:candidate.character??1}};
}
export function lspSucceeded(value) {
  if(value == null || value.isError === true || value.deny) return false;
  if(typeof value==='string')return value.trim().length>0 && !/^(?:no (?:references|definition|results)|error|lsp error|tool unavailable)/i.test(value.trim());
  if(typeof value!=='object')return false;
  if(value.error || value.result===null || value.result===undefined && value.content===undefined)return false;
  const data=value.result??value.content;
  if(typeof data==='string')return lspSucceeded(data);
  if(Array.isArray(data))return data.length>0;
  if(data && typeof data==='object')return Object.keys(data).length>0;
  return false;
}
export function conciseLspResult(value,limit=16000) {
  let raw='';
  try {raw=typeof value==='string'?value:JSON.stringify(value.result??value.content??value);}catch{return null;}
  if(!raw || raw.length>limit)return null; // Never truncate a semantic result invisibly.
  return raw;
}
