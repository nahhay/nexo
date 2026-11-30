// Funções puras: jamais inferem economia faturada a partir de texto.
export function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
export function percent(value) {
  const number = finite(value);
  return number === null ? '—' : `${number.toFixed(1)}%`;
}
export function number(value) {
  const n = finite(value);
  return n === null ? '—' : n.toLocaleString('pt-BR');
}
export function extractUsage(raw) {
  const x = raw && typeof raw === 'object' ? raw : {};
  const context = x.context && typeof x.context === 'object' ? x.context : {};
  const limits = Array.isArray(x.rateLimits) ? x.rateLimits : [];
  const limit = names => limits.find(x => names.includes(String(x?.kind || '').toLowerCase()));
  const five = limit(['five_hour','fivehour','5h']);
  const seven = limit(['seven_day','sevenday','7d','weekly']);
  const cost = x.cost && typeof x.cost === 'object' ? x.cost : {};
  return {
    contextTokens: finite(context.tokens), contextWindow: finite(context.window),
    contextPercent: finite(context.percent),
    fiveHourPercent: finite(five?.percentUsed),fiveHourResetAt:typeof five?.resetsAt==='string'?five.resetsAt:null,
    sevenDayPercent: finite(seven?.percentUsed),sevenDayResetAt:typeof seven?.resetsAt==='string'?seven.resetsAt:null,
    costUsd: finite(cost.usd ?? cost.totalUsd ?? cost.total),
    updated: Date.now(),
    official: !!(x.context || limits.length || x.cost),
  };
}
export function showCost(usage) {
  // Para assinaturas, custo em USD (quando há) é valor estimado de API, não cobrança adicional.
  return usage?.costUsd == null ? '—' : `US$ ${usage.costUsd.toFixed(4)} (estimativa)`;
}
export function outputTokenClaim(localReduced, recovered) {
  // Redução local em texto NUNCA é chamada de economia real de sessão.
  return {localTextApprox:Math.max(0,(finite(localReduced)||0)-(finite(recovered)||0)), verifiedSessionSavings:null};
}

export function lastTurnCache(raw){
 const x=raw&&typeof raw==='object'?raw:{};
 return {read:finite(x.cache_read_input_tokens??x.cacheReadInputTokens??x.cacheReadTokens),
   write:finite(x.cache_creation_input_tokens??x.cacheCreationInputTokens??x.cacheCreatedTokens)};
}

// Uso REAL somado por turno: `turn.complete` traz, de cada turno, a soma das respostas da API
// (contagens oficiais, não estimativas). Turnos de subagentes ficam separados. Nada vai ao modelo.
const nat=x=>Number.isSafeInteger(x)&&x>=0?x:0;
const emptyUsage=()=>({input:0,output:0,cacheRead:0,cacheWrite:0,cacheWrite5m:0,cacheWrite1h:0});
export function createLedger(){return {turns:0,turnsWithUsage:0,agentTurns:0,main:emptyUsage(),agents:emptyUsage(),models:{}};}
export function addTurnUsage(ledger,usage,{agent=false}={}){
 if(agent)ledger.agentTurns++;else ledger.turns++;
 if(!usage||typeof usage!=='object')return ledger;// interrupção ou erro de API: sem uso informado
 if(!agent)ledger.turnsWithUsage++;
 const b=agent?ledger.agents:ledger.main;
 b.input+=nat(usage.input_tokens);b.output+=nat(usage.output_tokens);b.cacheRead+=nat(usage.cache_read_input_tokens);
 const w=nat(usage.cache_creation_input_tokens),w5=nat(usage.ephemeral_5m_input_tokens),w1=nat(usage.ephemeral_1h_input_tokens);
 b.cacheWrite+=w;
 if(w5+w1>0){b.cacheWrite5m+=w5+Math.max(0,w-w5-w1);b.cacheWrite1h+=w1;}else b.cacheWrite5m+=w;
 if(typeof usage.model==='string'&&/^[\w.:@-]{1,80}$/.test(usage.model))ledger.models[usage.model]=(ledger.models[usage.model]||0)+1;
 return ledger;
}
// Custo fixo do Nexo no contexto, a partir do detalhamento local do /context (`breakdown: 'summary'`,
// sem chamadas à API): esquemas das ferramentas MCP do Nexo (carregadas ou sob demanda) e a skill.
export function nexoFixedCost(breakdown){
 if(!breakdown||typeof breakdown!=='object')return null;
 const tools=(Array.isArray(breakdown.mcpTools)?breakdown.mcpTools:[]).filter(t=>typeof t?.name==='string'&&/^mcp__nexo__/.test(t.name));
 const skills=(Array.isArray(breakdown.skills?.skillFrontmatter)?breakdown.skills.skillFrontmatter:[]).filter(s=>s?.pluginName==='nexo');
 const sum=a=>a.reduce((n,x)=>n+nat(x.tokens),0);
 return {mcpTools:tools.length,mcpToolsLoaded:tools.filter(t=>t.isLoaded===true).length,
  mcpLoadedTokens:sum(tools.filter(t=>t.isLoaded===true)),mcpDeferredTokens:sum(tools.filter(t=>t.isLoaded!==true)),
  skills:skills.length,skillTokens:sum(skills),totalTokens:nat(breakdown.totalTokens)};
}
