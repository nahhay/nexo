// Rigoroso nunca concede permissões ou nega operações necessárias.
// Limita apenas consultas textuais amplas; resultado continua paginável.
export const STRICT_GREP_LIMIT = 80;
export function strictGrepPlan(e,{mode='assistir',enabled=true}={}) {
  if(!enabled || mode!=='rigoroso' || e?.tool!=='Grep')return null;
  const input=e;
  if(input.output_mode!=='content' || input.multiline===true || input.offset!==undefined || input.head_limit!==undefined ||
     input['-A']!==undefined || input['-B']!==undefined || input['-C']!==undefined ||
     input.context!==undefined || input.context_before!==undefined || input.context_after!==undefined)return null;
  if(typeof input.pattern!=='string' || !input.pattern || input.pattern.length>2048)return null;
  // Em uma busca que já delimita os resultados, preservar o pedido literal.
  if(input.glob || input.type)return null;
  return {input:{...input,head_limit:STRICT_GREP_LIMIT},reason:`Nexo Rigoroso: limite inicial de ${STRICT_GREP_LIMIT} resultados; repita com head_limit explícito ou offset para recuperar mais. Nenhuma ocorrência foi declarada inexistente.`};
}
export function strictPlanIsPaged(result){
  return !!result && typeof result==='object' && !!result.input && result.input.head_limit===STRICT_GREP_LIMIT;
}
