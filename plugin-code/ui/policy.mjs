const READ = new Set(['Read']);
const SEARCH = new Set(['Grep','Glob']);
const SHELL = new Set(['Bash','PowerShell']);
const WRITES = new Set(['Edit','Write','NotebookEdit','MultiEdit']);
export const MODES = ['observar','avisar','assistir','rigoroso'];
export function normalizeMode(mode) { return MODES.includes(mode) ? mode : 'assistir'; }
export function toolCategory(name) {
  if(READ.has(name))return 'leitura';
  if(SEARCH.has(name))return 'busca';
  if(SHELL.has(name))return 'shell';
  if(WRITES.has(name))return 'edicao';
  return 'outro';
}
export function toolLabel(name) {
  // Apenas o nome da ferramenta, sem argumento, prompt, path ou comando.
  return typeof name === 'string' && name.length < 64 && /^[\w.:-]+$/.test(name) ? name : 'ferramenta';
}
export function createTelemetry() {
  return {calls:0,byCategory:{leitura:0,busca:0,shell:0,edicao:0,outro:0},turns:0,activity:[]};
}
export function observe(telemetry, tool) {
  const name=toolLabel(tool), category=toolCategory(name);
  telemetry.calls++;
  telemetry.byCategory[category]++;
  telemetry.activity.unshift({kind:'chamada',name,category,at:Date.now()});
  telemetry.activity.length=Math.min(telemetry.activity.length,25);
  return telemetry;
}
export function recordEvent(telemetry,name) {
  telemetry.activity.unshift({kind:'evento',name,at:Date.now()});
  telemetry.activity.length=Math.min(telemetry.activity.length,25);
}
