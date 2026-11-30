'use strict';
// Painel Mod: contadores de UMA sessão (identificador SHA-256 truncado).
// Nenhum prompt, caminho, comando ou saída de ferramenta é retornado.
const {report}=require('./agent-core.cjs');
const {readStats}=require('./stats-store.cjs');
const hash=process.argv[2]||'';
if(!/^[a-f0-9]{20}$/.test(hash)){
  console.error('Identificador inválido');process.exitCode=2;
}else{
  const d=report({sessionFilter:hash});const all=readStats();
  process.stdout.write(JSON.stringify({
    events:d.events,textReduction:d.textReduction,integrity:d.integrity,context:d.context,diagnostics:d.diagnostics,recent:d.recent,
    allSessions:{compactions:all.events||0,charsBefore:all.charsBefore||0,charsAfter:all.charsAfter||0},
    warning:'Redução de texto local; não são tokens faturados nem economia confirmada.'
  })+'\n');
}
