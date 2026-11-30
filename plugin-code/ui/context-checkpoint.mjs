// Checkpoint explícito, mínimo e local. Não guarda prompts de sistema ou saídas de ferramentas.
const ROLES=new Set(['user','assistant']);
export function extractText(message) {
  if(!message || typeof message!=='object')return '';
  const content=message.content ?? message.message?.content;
  if(typeof content==='string')return content;
  if(!Array.isArray(content))return '';
  return content.filter(x=>x && x.type==='text' && typeof x.text==='string').map(x=>x.text).join('\n');
}
export function buildCheckpoint(messages,{maxChars=16000,maxMessages=24}={}) {
  if(!Array.isArray(messages))return null;
  const selected=[];
  // Apenas mensagens do usuário/assistente; tool calls, sistema e tool outputs excluídos.
  for(const m of messages.slice(-Math.max(1,Math.min(256,maxMessages*3)))) {
    const role=m?.role ?? m?.message?.role;
    if(!ROLES.has(role))continue;
    const text=extractText(m);
    if(!text.trim())continue;
    selected.push({role,text:text.slice(0,2500)});
  }
  const tail=selected.slice(-Math.max(1,Math.min(40,maxMessages)));
  const budget=Math.max(200,Math.min(30000,maxChars));
  const kept=[];let bytes=0;
  for(let i=tail.length-1;i>=0;i--){
    const item=tail[i];const size=item.text.length+item.role.length+8;
    if(bytes+size>budget)break;
    kept.unshift(item);bytes+=size;
  }
  if(!kept.length)return null;
  return {schema:1,createdAt:Date.now(),entries:kept,
    clipped:kept.length<selected.length,privacy:'Contém mensagens do usuário e do assistente, em armazenamento local. NÃO criptografado; nunca salvo automaticamente.'};
}
export function checkpointText(value) {
  if(value?.schema!==1 || !Array.isArray(value.entries))return '';
  const content=value.entries.filter(x=>ROLES.has(x.role)&&typeof x.text==='string').map(x=>`${x.role==='user'?'USUÁRIO':'ASSISTENTE'}:\n${x.text}`).join('\n\n');
  return content.slice(0,20000);
}
