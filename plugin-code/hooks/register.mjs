// Nexo Mod nativo: painel e observabilidade sem chamadas de modelo.
// O motor clássico permanece isolado até a comparação de equivalência.
import {extractUsage,percent,number,showCost,lastTurnCache,createLedger,addTurnUsage,nexoFixedCost} from '../ui/metrics.mjs';
import {createTelemetry,observe,recordEvent,normalizeMode} from '../ui/policy.mjs';
import {sha256Short} from '../ui/hash.mjs';
import {createNativeEngine,semanticHint,sourceRead,verifiedSnapshot} from '../ui/native-engine.mjs';
import {hasLspTool,planNavigation,validSymbol,lspSucceeded,conciseLspResult} from '../ui/lsp-router.mjs';
import {strictGrepPlan} from '../ui/strict-engine.mjs';
import {buildCheckpoint,checkpointText} from '../ui/context-checkpoint.mjs';

const PANE = 'nexo-dashboard';
let tab = 'resumo';
let mode = 'assistir';
let notifications = true;
// readCache é opt-in: reutilizar um Read idêntico NÃO reduz os tokens enviados ao modelo.
let controls = {compact:true,focus:true,lsp:true,strictPaging:true,readCache:false,archive:true};
const CONTROL_DEFAULTS = {compact:true,focus:true,lsp:true,strictPaging:true,readCache:false,archive:true};
let toolErrors = 0;
let configApplied = false;
let controlNotice = null;
let usage = null;
let lastTurnTokens = null;
let history = createTelemetry();
let paneOpened = false;
let audit = null;
let classic = null;
let optimize = null;
let compaction = null;
let lspAvailable = false;
let lastClassicRefresh = 0;
let notifiedContextHigh = false;
let nativeEngine=createNativeEngine();
let lastLspAdvice=0;
let strictPages=0;
let lspCalls=0;
let lspFallbacks=0;
let rawRecoveries=0;
let lastCheckpoint=null;
let checkpointStatus=null;
// Uso real somado por turno (turn.complete) e custo fixo medido sob demanda (/context resumido).
let ledger=createLedger();
let fixedCost=null;

async function sessionHash($) {
  // A API de Mods exige chamada direta; inspecionar $.session.id como valor
  // é rejeitado pelo validador oficial.
  const sid=await $.session.id();
  if(typeof sid!=='string'||!sid)return null;
  return sha256Short(sid);
}
async function applyControls($){
  configApplied=false;
  try{
    const hash=await sessionHash($);
    if(hash){
      const script=$.plugin.root.replace(/\\/g,'/')+'/scripts/mode-config.cjs';
      const argv=['node',script,hash,mode,...['compact','focus','lsp','readCache','archive'].map(k=>controls[k]?'1':'0')];
      const result=await $.process.run(argv);
      configApplied=result.exitCode===0;
    }
  }catch{}
  redraw($);
  return configApplied;
}
async function persist($,key,value){try{await $.store.set(key,value);return true;}catch{return false;}}
// Uma preferência só vale se a configuração dos hooks foi gravada. Se a gravação falhar, o valor
// anterior volta (painel e hooks coerentes, nada é salvo) e o erro fica visível no Controle.
async function changeSetting($,{read,write,storeKey,label}){
  const previous=read();write();
  if(await applyControls($)){
    controlNotice=await persist($,storeKey,read())?null:`${label}: aplicado nesta sessão, mas não foi salvo para as próximas sessões.`;
  }else{
    write(previous);await applyControls($);
    controlNotice=`${label}: falha ao gravar a configuração dos hooks; valor anterior mantido.`;
  }
  redraw($);
}
async function setControl($,key,value,label){
  await changeSetting($,{read:()=>controls[key],write:(v=!!value)=>{controls[key]=v;},storeKey:'nexo-control-'+key,label});
}

async function refreshClassic($,{force=false}={}) {
  if(!force && Date.now()-lastClassicRefresh<8000)return;
  lastClassicRefresh=Date.now();
  try {
    const hash=await sessionHash($);if(!hash)return;
    const script=$.plugin.root.replace(/\\/g,'/')+'/scripts/dashboard-snapshot.cjs';
    const run=await $.process.run(['node',script,hash]);
    if(run.exitCode!==0)return;
    const value=JSON.parse(run.stdout);
    if(typeof value.events==='number')classic=value;
  }catch{}
  redraw($);
}

async function auditInstructions($) {
  audit={status:'Analisando instruções locais...'};
  redraw($);
  try {
    const cwd=await $.session.cwd();
    const script=$.plugin.root.replace(/\\/g,'/')+'/scripts/instruction-audit.cjs';
    const run=await $.process.run(['node',script,cwd]);
    if(run.exitCode!==0)throw new Error('O auditor local falhou.');
    const data=JSON.parse(run.stdout);
    audit={status:'Concluído',files:(data.files||[]).slice(0,7).map(x=>({name:x.file,approx:x.estimatedTextTokens})),
      warnings:data.warnings||[],total:data.totalEstimatedTextTokens,limited:data.limited,duplicates:data.duplicates?.length??0};
  } catch {
    audit={status:'Indisponível: não foi possível executar o auditor local.',files:[],warnings:[]};
  }
  redraw($);
}

async function optimizeContext($){
  optimize={status:'Verificando índices e instruções locais...'};redraw($);
  try{
    const cwd=await $.session.cwd();
    const script=$.plugin.root.replace(/\\/g,'/')+'/scripts/optimize-plan.cjs';
    const result=await $.process.run(['node',script,cwd]);
    if(result.exitCode!==0||result.isStdoutTruncated)throw Error('Análise incompleta');
    optimize={status:'Índice local atualizado; código-fonte e instruções preservados',...JSON.parse(result.stdout)};
  }catch{optimize={status:'Análise indisponível; nenhuma alteração foi feita.',suggestions:[]};}
  redraw($);
}
async function compactManually($){
  // Ação explícita; usa a API oficial. Jamais compacta automaticamente por uma estimativa.
  compaction='Solicitação em andamento...';redraw($);
  try{
    const result=await $.session.compact();
    // `{ skip }`: o Claude Code (ou outro plugin/hook PreCompact) recusou; nada foi compactado.
    compaction=typeof result?.skip==='string'?`Compactação não realizada pelo Claude Code: ${result.skip.slice(0,160)}`
      :'Compactação solicitada ao Claude Code. Consulte o histórico para confirmar a conclusão.';
  }catch{
    compaction='Não foi possível compactar nesta interface; use /compact diretamente no Claude Code.';
  }
  redraw($);
}
// Um checkpoint contém mensagens: nunca salvar sem clique do usuário.
async function saveCheckpoint($){
  checkpointStatus='Preparando checkpoint local...';redraw($);
  try{
    const messages=await $.session.messages();
    const backup=buildCheckpoint(messages);
    if(!backup)throw Error('sem mensagens completas disponíveis');
    await $.store.set('nexo-last-checkpoint',backup);
    lastCheckpoint=backup;
    checkpointStatus='Salvo localmente, sem chamadas ao modelo. Não criptografado; contém mensagens privadas.';
  }catch{checkpointStatus='Não foi possível salvar mensagens nesta sessão.';}
  redraw($);
}
async function copyCheckpoint($){
  if(!lastCheckpoint){checkpointStatus='Nenhum checkpoint disponível.';redraw($);return;}
  try{await $.ui.copy(checkpointText(lastCheckpoint));checkpointStatus='Checkpoint copiado: cole manualmente apenas se precisar recuperar contexto. Isso consumirá tokens.';}
  catch{checkpointStatus='Cópia indisponível nesta interface.';}
  redraw($);
}
async function deleteCheckpoint($){
  try{await $.store.delete('nexo-last-checkpoint');lastCheckpoint=null;checkpointStatus='Checkpoint apagado do armazenamento do Nexo.';}
  catch{checkpointStatus='Não foi possível excluir o checkpoint.';}
  redraw($);
}
// Custo fixo do Nexo no contexto: detalhamento LOCAL do /context ('summary' não chama a API).
async function measureFixedCost($){
  fixedCost={status:'Medindo...'};redraw($);
  try{const data=await $.session.usage({breakdown:'summary'});const v=nexoFixedCost(data?.context?.breakdown);
    fixedCost=v?{status:'ok',...v}:{status:'Detalhamento indisponível nesta sessão.'};}
  catch{fixedCost={status:'Detalhamento indisponível nesta sessão.'};}
  redraw($);
}
async function refreshUsage($) {
  try {
    const data = await $.session.usage();
    usage = extractUsage(data);
  } catch {
    // Um dado indisponível não deve interromper Claude nem inventar valores.
    usage = null;
  }
  $.ui.invalidate('ui.render');
}
function uiText(elements,text,dim=false){return elements.Text({children:[String(text)], ...(dim?{dimColor:true}:{})});}
function heading(elements,text){return elements.Text({children:[text],bold:true});}
function redraw($){$.ui.invalidate('ui.render');}

export function register(on) {
  on('session.start', async ($,e,next) => {
    lastClassicRefresh=0;notifiedContextHigh=false;lastTurnTokens=null;history=createTelemetry();nativeEngine=createNativeEngine();lastLspAdvice=0;strictPages=0;lspCalls=0;lspFallbacks=0;rawRecoveries=0;toolErrors=0;ledger=createLedger();fixedCost=null;lastCheckpoint=null;checkpointStatus=null;usage=null;classic=null;optimize=null;audit=null;compaction=null;lspAvailable=false;controlNotice=null;
    try {
      const storedMode=await $.store.get('nexo-mode');
      const storedNotify=await $.store.get('nexo-notifications');
      mode=normalizeMode(storedMode);
      notifications=storedNotify!==false;
      for(const k of Object.keys(CONTROL_DEFAULTS)){
        const v=await $.store.get('nexo-control-'+k);
        controls[k]=typeof v==='boolean'?v:CONTROL_DEFAULTS[k];
      }
    } catch {}
    try {lastCheckpoint=await $.store.get('nexo-last-checkpoint')??null;}catch{}
    await applyControls($);
    // Ferramenta sob demanda: só entra no contexto quando Claude precisa procurar símbolos.
    try {
      await $.tool.register({
        name:'symbol_lookup',
        description:'Navegar por símbolos do projeto em níveis: posição (padrão; LSP nativo quando ativo e posição verificada), assinatura com intervalo, corpo exato do bloco ou mapa de um arquivo/pasta. Índice local conferido com o arquivo atual; fim do bloco é heurístico. Não são referências completas. Grep para texto literal; Read para o arquivo inteiro.',
        inputSchema:{type:'object',properties:{symbol:{type:'string',description:'Nome exato do símbolo, sem regex'},operation:{type:'string',enum:['definition','references','hover','implementation'],description:'Intenção semântica, não pesquisa literal'},
          detail:{type:'string',enum:['posicao','assinatura','corpo','mapa'],description:'posicao (padrão) · assinatura · corpo (texto exato) · mapa (de path)'},
          file:{type:'string',description:'Arquivo relativo, para escolher entre definições homônimas'},path:{type:'string',description:'Arquivo ou pasta relativa (detail=mapa)'}},additionalProperties:false},
        isDeferred:true
      });
    }catch{}
    try {
      await $.tool.register({
        name:'recover_output',
        description:'Recuperar linhas exatas de uma saída de Bash/PowerShell que o Nexo compactou antes. Requer id exibido na nota NEXO; não acessa arquivos arbitrários e não faz chamada de modelo.',
        inputSchema:{type:'object',properties:{id:{type:'string'},start:{type:'integer',minimum:1,maximum:1000000},limit:{type:'integer',minimum:1,maximum:200}},required:['id'],additionalProperties:false},
        isDeferred:true
      });
    }catch{}
    try {
      const list=await $.tool.list();
      lspAvailable=hasLspTool(list);
    }catch{}
    await $.command.register({name:'nexo',description:'Abrir o painel Nexo de uso e automações',immediate:true});
    // A lateral abre sem tomar o foco; se o terminal for estreito, /nexo a abre sob demanda.
    try { const placed=await $.ui.open({id:PANE,title:'Nexo'}); paneOpened=placed?.isPlaced===true; } catch {}
    // A leitura das métricas começa após o início real da sessão.
    const result=await next(e);
    await refreshUsage($);
    return result;
  });

  on('command.run',{command:'nexo'},async ($) => {
    try {await $.ui.open({id:PANE,title:'Nexo',focus:true});paneOpened=true;} catch {}
    return {};
  });

  // 0.6.3: a descrição do Grep NÃO é mais alterada. Texto acrescentado à descrição
  // de uma ferramenta é custo fixo em TODO turno, sem benefício medido.
  on('tool.describe',async ($,e,next)=>{
    const name=String(e?.tool||e?.name||'');
    if(/(?:^|[._:-])lsp(?:$|[._:-])|goToDefinition|findReferences/i.test(name))lspAvailable=true;
    return next(e);
  });

  on('tool.call', async ($,e,next) => {
    // Roteamento semântico explícito: nunca altera automaticamente Grep literal.
    if(e.tool==='mcp__nexo__symbol_lookup'){
      const detail=e.detail??'posicao';
      if(!['posicao','assinatura','corpo','mapa'].includes(detail))return {result:'Nexo: detail inválido (posicao, assinatura, corpo ou mapa).'};
      if(detail==='mapa'?typeof e.path!=='string'||!e.path:!validSymbol(e.symbol))return {result:detail==='mapa'?'Nexo: informe path (arquivo ou pasta relativa ao projeto).':'Nexo: informe um símbolo válido.'};
      try{
        const cwd=await $.session.cwd();
        const script=$.plugin.root.replace(/\\/g,'/')+'/scripts/symbol-lookup.cjs';
        const extra=[...(detail!=='posicao'?['--detail',detail]:[]),...(typeof e.file==='string'&&e.file?['--file',e.file]:[]),...(detail==='mapa'?['--path',e.path]:[])];
        const run=await $.process.run(['node',script,cwd,detail==='mapa'?'-':e.symbol,...extra]);
        // Níveis progressivos: dados exatos do arquivo local, sem roteamento LSP.
        if(detail!=='posicao'){
          if(run.exitCode===0&&!run.isStdoutTruncated){recordEvent(history,'consulta progressiva de símbolos');redraw($);return {result:run.stdout};}
          return {result:'Nexo: consulta indisponível ('+String(run.stderr||'').trim().slice(0,160)+'). Use Grep ou Read.'};
        }
        if(run.exitCode===0&&!run.isStdoutTruncated){
          const data=JSON.parse(run.stdout);
          const operation=e.operation??'definition';
          const plan=planNavigation({symbol:e.symbol,operation,candidate:data.matches?.[0],lspAvailable,lspEnabled:controls.lsp});
          if(plan.route==='reject')return {result:'Nexo: '+plan.reason};
          // Somente a primeira localização não ambígua pode ser usada como ponto de partida.
          if(plan.route==='lsp' && data.total===1 && (mode==='assistir'||mode==='rigoroso')){
            try{
              const lsp=await $.tool.call({tool:'LSP',...plan.args});
              const concise=conciseLspResult(lsp);
              if(lspSucceeded(lsp) && concise){
                lspCalls++;recordEvent(history,'LSP executado');redraw($);
                return {result:`Nexo LSP ${operation}: ${concise}`};
              }
            }catch{}
            lspFallbacks++;recordEvent(history,'LSP indisponível; índice preservado');
          }
          recordEvent(history,'consulta local de símbolos');redraw($);
          return {result:JSON.stringify({...data,semanticOperation:operation,
            evidence:plan.route==='lsp'?'Posição válida; LSP não forneceu resultado utilizável.':'Navegação pelo índice, não evidência de referências completas.',
            note:operation==='references'?'Índice de definições não contém lista completa de referências; use LSP diretamente ou Grep limitado.':data.note})};
        }
      }catch{}
      return {result:'Nexo: índice indisponível. Utilize LSP ou busca normal.'};
    }
    if(e.tool==='mcp__nexo__recover_output'){
      if(typeof e.id!=='string'||!/^\d{13}-[a-f0-9]{10}\.txt$/.test(e.id))return {result:'Nexo: identificador inválido.'};
      const start=e.start??1, limit=e.limit??80;
      if(!Number.isSafeInteger(start)||start<1||start>1000000||!Number.isSafeInteger(limit)||limit<1||limit>200)return {result:'Nexo: intervalo inválido.'};
      try{
        const script=$.plugin.root.replace(/\\/g,'/')+'/scripts/recover-output.cjs';
        const hash=await sessionHash($);
        const run=await $.process.run(['node',script,e.id,String(start),String(limit),...(hash?[hash]:[])]);
        if(run.exitCode===0&&!run.isStdoutTruncated){
          rawRecoveries++;recordEvent(history,'trecho original recuperado');redraw($);
          return {result:run.stdout};
        }
      }catch{}
      return {result:'Nexo: original indisponível. Pode ter expirado da retenção local.'};
    }
    // Medição independente do motor clássico; nunca substitui permissões.
    observe(history,e.tool);
    if(['Write','Edit','MultiEdit','NotebookEdit','Bash','PowerShell'].includes(e.tool))nativeEngine.clear();
    const hint=semanticHint(e,{available:lspAvailable,enabled:controls.lsp && (mode==='assistir'||mode==='rigoroso')});
    if(hint && Date.now()-lastLspAdvice>60_000){
      lastLspAdvice=Date.now();
      recordEvent(history,'LSP sugerido');
      // Dica visual; não injetamos mensagens em toda busca.
      try{await $.ui.toast(hint);}catch{}
    }
    redraw($);
    const result=await next(e);
    // Integridade: falhas de ferramenta observadas no próprio processo (sem hook extra).
    if(result?.isError){toolErrors++;redraw($);}
    return result;
  });

  // Rigoroso: apenas pagina uma busca textual amplíssima após permissão.
  // Nunca troca texto por semântica nem nega o acesso ao resultado integral.
  on('tool.run',{tool:'Grep'},async ($,e,next)=>{
    const plan=strictGrepPlan(e,{mode,enabled:controls.strictPaging});
    if(!plan)return next(e);
    const output=await next(plan.input);
    strictPages++;
    recordEvent(history,'Grep paginado; pode ampliar com offset/head_limit');redraw($);
    return output;
  });

  // tool.run ocorre após o controle oficial de permissões (Claude Code >=2.1.326).
  // Só reaproveita resposta original de Read idêntico e arquivo comprovadamente inalterado.
  on('tool.run',{tool:'Read'},async ($,e,next)=>{
    const enabled=controls.readCache && (mode==='assistir'||mode==='rigoroso');
    const read=enabled?sourceRead(e):null;
    if(!read)return next(e);
    const before=await verifiedSnapshot($,read.file);
    const decision=nativeEngine.probe(e,before?.stat,{enabled,digest:before?.digest});
    if(decision.hit){recordEvent(history,'leitura local reutilizada');redraw($);return decision.result;}
    const result=await next(e);
    if(decision.eligible){
      const after=await verifiedSnapshot($,read.file);
      nativeEngine.remember(e,decision.fp,result,after?.stat,{digest:after?.digest});
    }
    return result;
  });

  on('turn.complete',async ($,e,next)=>{
    addTurnUsage(ledger,e.usage,{agent:!!e.agentId});
    if(!e.agentId){
      history.turns++;
      // Uso do último turno, quando presente, é diferenciado do contexto total.
      lastTurnTokens=e.usage ?? null;
      recordEvent(history,e.isAborted?'turno interrompido':'turno concluído');
      redraw($);
    }
    return next(e);
  });

  on('session.measure',async ($,e,next)=>{
    const result=await next(e);
    await refreshUsage($);
    await refreshClassic($);
    if(notifications && usage?.contextPercent!=null){
      if(usage.contextPercent>=85&&!notifiedContextHigh){
        notifiedContextHigh=true;
        try{await $.ui.toast('Nexo: contexto acima de 85%. Revise se deseja compactar a conversa.');}catch{}
      } else if(usage.contextPercent<80)notifiedContextHigh=false;
    }
    return result;
  });

  on('ui.render',{component:'AbovePrompt'},async ($,e,next)=>{
    const {Box,Text,Button}=$.ui.resolve(e);
    const pct=usage?.contextPercent == null?'—':percent(usage.contextPercent);
    const five=usage?.fiveHourPercent == null?'—':percent(usage.fiveHourPercent);
    const row=Box({flexDirection:'row',columnGap:2,children:[
      Text({children:[`Nexo · contexto ${pct} · 5h ${five} · chamadas ${history.calls}`]}),
      Button({key:'nexo-open',label:'Painel',plain:true,onPress:async()=>{try{await $.ui.open({id:PANE,title:'Nexo',focus:true});paneOpened=true;}catch{}}})
    ]});
    // Compatível com instalações anteriores a 2.1.323: preserva outras faixas.
    const previous=await next(e);
    return Box({flexDirection:'column',children:[...(previous?[previous]:[]),row]});
  });

  on('ui.render',{component:'Pane'},async ($,e,next)=>{
    if(e.requestId!==PANE)return next(e);
    const ui=$.ui.resolve(e);const {Box,Button,Select}=ui;
    const tabButton=([id,label])=>Button({key:'nexo-tab-'+id,label,plain:true,dimColor:tab!==id,onPress:()=>{tab=id;redraw($);}});
    const tabs=Box({flexDirection:'column',children:[
      Box({flexDirection:'row',columnGap:2,children:[['resumo','Resumo'],['atividade','Atividade'],['config','Controle']].map(tabButton)}),
      Box({flexDirection:'row',columnGap:2,children:[['audit','Auditoria'],['optimize','Otimizar']].map(tabButton)})
    ]});
    let body=[];
    if(tab==='resumo'){
      body=[
        heading(ui,'Consumo informado pelo Claude'),
        uiText(ui,`Contexto: ${percent(usage?.contextPercent)} (${number(usage?.contextTokens)} / ${number(usage?.contextWindow)} tokens)`),
        uiText(ui,`Limite de 5 horas: ${percent(usage?.fiveHourPercent)}`),
        uiText(ui,`Limite de 7 dias: ${percent(usage?.sevenDayPercent)}`),
        uiText(ui,`Custo API equivalente: ${showCost(usage)}`,true),
        uiText(ui,`Renovação 5h: ${usage?.fiveHourResetAt||'indisponível'}`,true),
        uiText(ui,`Renovação 7d: ${usage?.sevenDayResetAt||'indisponível'}`,true),
        uiText(ui,`Último turno: ${lastTurnTokens?'dados recebidos':'indisponível'}`,true),
        uiText(ui,`Tokens de entrada no último turno: ${number(lastTurnTokens?.input_tokens ?? lastTurnTokens?.inputTokens)}`),
        uiText(ui,`Tokens de saída no último turno: ${number(lastTurnTokens?.output_tokens ?? lastTurnTokens?.outputTokens)}`),
        uiText(ui,`Cache lido no último turno: ${number(lastTurnCache(lastTurnTokens).read)}`),
        uiText(ui,`Cache criado no último turno: ${number(lastTurnCache(lastTurnTokens).write)}`),
        uiText(ui,''),
        heading(ui,'Uso real desta sessão (somado por turno, informado pelo Claude Code)'),
        uiText(ui,`Turnos: ${ledger.turns} (com uso informado: ${ledger.turnsWithUsage}) · turnos de subagentes: ${ledger.agentTurns}`),
        uiText(ui,`Entrada nova: ${number(ledger.main.input)} · cache criado: ${number(ledger.main.cacheWrite)} (1 h: ${number(ledger.main.cacheWrite1h)}) · cache lido: ${number(ledger.main.cacheRead)} · saída: ${number(ledger.main.output)}`),
        ...(ledger.agentTurns?[uiText(ui,`Subagentes: entrada ${number(ledger.agents.input)} · cache criado ${number(ledger.agents.cacheWrite)} · cache lido ${number(ledger.agents.cacheRead)} · saída ${number(ledger.agents.output)}`,true)]:[]),
        uiText(ui,`Custo estimado da sessão (Claude Code, não é fatura): ${showCost(usage)}`,true),
        uiText(ui,fixedCost?.status==='ok'?`Custo fixo do Nexo: ${fixedCost.mcpTools} ferramentas MCP (${fixedCost.mcpToolsLoaded} carregadas, ${number(fixedCost.mcpLoadedTokens)} tokens; sob demanda ${number(fixedCost.mcpDeferredTokens)}) · skill ${number(fixedCost.skillTokens)} tokens`:`Custo fixo do Nexo: ${fixedCost?.status||'não medido'}`,true),
        Button({key:'nexo-fixed-cost',label:'Medir custo fixo do Nexo (estimativa local do /context)',onPress:()=>measureFixedCost($)}),
        heading(ui,'1 · Economia confirmada'),
        uiText(ui,'Indisponível nesta sessão: exige comparação A/B oficial (dev/evals). Nenhum número abaixo é economia faturada.',true),
        heading(ui,'2 · Redução de texto (saídas substituídas)'),
        uiText(ui,`Compactações: ${classic?.textReduction?.compactions??'—'} · caracteres ${number(classic?.textReduction?.charsBefore)} → ${number(classic?.textReduction?.charsAfter)}`),
        uiText(ui,`Unidades estimadas (não tokens): ${number(classic?.textReduction?.approxBefore)} → ${number(classic?.textReduction?.approxAfter)}`,true),
        uiText(ui,`Contexto acrescentado pelo Nexo: ${number(classic?.context?.focusChars)} caracteres em ${classic?.context?.focusSuggestions??'—'} sugestões de localização`,true),
        heading(ui,'3 · Desempenho'),
        uiText(ui,`${history.calls} chamadas · ${history.turns} turnos · ${history.byCategory.leitura} leituras · ${history.byCategory.busca} buscas · ${history.byCategory.shell} comandos`),
        uiText(ui,`Cache de Read (opcional, ${controls.readCache?'ligado':'desligado'}): ${nativeEngine.stats.hits} reutilizações — economiza execução, NÃO tokens`,true),
        uiText(ui,`LSP: ${lspCalls} concluídas · ${lspFallbacks} fallback · buscas paginadas: ${strictPages}`,true),
        heading(ui,'4 · Integridade'),
        uiText(ui,`Erros mantidos nas prévias: ${classic?.integrity?.errorsPreserved??'—'} · originais consultados: ${classic?.integrity?.rawRecoveries??'—'} (nesta interface: ${rawRecoveries}) · falhas de ferramenta: ${toolErrors}`),
        heading(ui,'5 · Diagnóstico'),
        uiText(ui,`Não compactadas (saídas ≥ 5.000 caracteres): ${Object.entries(classic?.diagnostics?.skipReasons||{}).map(([k,v])=>`${k} ${v}`).join(' · ')||'nenhuma'}`,true),
        Button({key:'nexo-refresh',label:'Atualizar estatísticas',onPress:async()=>{await refreshUsage($);await refreshClassic($,{force:true});}}),
      ];
    } else if(tab==='atividade'){
      body=[heading(ui,'Eventos recentes (metadados)')];
      for(const x of history.activity.slice(0,12))body.push(uiText(ui,`${x.kind==='chamada'?'·':'✓'} ${x.name} ${x.category?'('+x.category+')':''}`));
      if(!history.activity.length)body.push(uiText(ui,'Nenhuma operação observada nesta sessão.',true));
      body.push(heading(ui,'Intervenções registradas pelos hooks'));
      const names={focus:'Localização sugerida',bash_compacted:'Log compactado',raw_recovery:'Original consultado',skip:'Não compactado'};
      for(const item of (classic?.recent||[]).slice(-12).reverse())body.push(uiText(ui,`${item.tool||'Evento'} · ${names[item.kind]||item.kind}${item.reason?' ('+item.reason+')':''}`));
      if(!classic?.recent?.length)body.push(uiText(ui,'Ainda não há intervenções registradas para esta sessão.',true));
      body.push(uiText(ui,'Este histórico não armazena prompts, comandos, caminhos nem conteúdo. O checkpoint manual da aba Otimizar é separado e pode guardar mensagens privadas.',true));
    } else if(tab==='audit'){
      body=[heading(ui,'Auditoria de instruções'),uiText(ui,'Só examina metadados dos arquivos encontrados; não chama o modelo.'),
        Button({key:'nexo-audit',label:'Auditar CLAUDE.md e skills',onPress:()=>auditInstructions($)})];
      if(audit){
        body.push(uiText(ui,audit.status));
        if(audit.total!==undefined)body.push(uiText(ui,`Total de texto estimado: ${number(audit.total)} (não é consumo real)`));
        for(const f of audit.files||[])body.push(uiText(ui,`${f.name}: ~${number(f.approx)} tokens de texto`));
        if(audit.duplicates)body.push(uiText(ui,`Grupos com cópias idênticas: ${audit.duplicates}`));
        for(const warning of (audit.warnings||[]).slice(0,6))body.push(uiText(ui,`Atenção: ${warning.description||warning.type}`));
        if(audit.limited)body.push(uiText(ui,'Auditoria parcial: limite de arquivos atingido.',true));
      }
    } else if(tab==='optimize'){
      body=[heading(ui,'Otimização segura de contexto'),
        uiText(ui,'Atualiza o índice local e analisa oportunidades sem consumir tokens do modelo.'),
        Button({key:'nexo-optimize',label:'Atualizar índice e otimizar busca',onPress:()=>optimizeContext($)}),
        Button({key:'nexo-compact',label:'Compactar conversa agora',onPress:()=>compactManually($)}),
        heading(ui,'Recuperação de contexto (opcional)'),
        uiText(ui,'Salvar checkpoint armazena parte das mensagens localmente, em texto NÃO criptografado. Nunca é feito automaticamente; não inclui saídas de ferramentas. Não restaura o contexto oculto do modelo.',true),
        Button({key:'nexo-checkpoint-save',label:'Salvar checkpoint local (contém mensagens)',onPress:()=>saveCheckpoint($)}),
        Button({key:'nexo-checkpoint-copy',label:'Copiar último checkpoint',onPress:()=>copyCheckpoint($)}),
        Button({key:'nexo-checkpoint-delete',label:'Excluir checkpoint',onPress:()=>deleteCheckpoint($)}),
        uiText(ui,checkpointStatus|| (lastCheckpoint?'Checkpoint local disponível.':'Nenhum checkpoint salvo.'),true),
        uiText(ui,'Compactar usa o mecanismo do Claude Code, pode consumir tokens e resumir detalhes. Não há recuperação integral garantida.',true)];
      if(compaction)body.push(uiText(ui,compaction));
      if(optimize){body.push(uiText(ui,optimize.status));
        if(optimize.indexFiles!=null)body.push(uiText(ui,`Índice: ${optimize.indexFiles} arquivos · instruções: ${optimize.instructions?.files??0} arquivos`));
        if(optimize.indexRefresh)body.push(uiText(ui,`Reindexação: ${optimize.indexRefresh.updated} alterados · ${optimize.indexRefresh.unchanged} preservados${optimize.indexRefresh.limited?' · limite atingido':''}`));
        for(const hint of (optimize.suggestions||[]).slice(0,8))body.push(uiText(ui,`${hint.priority||'nota'} · ${hint.action}`));
        body.push(uiText(ui,'Planejamento não altera o contexto interno do modelo.',true));}
    } else {
      body=[
        heading(ui,'Preferências do painel'),
        Select({key:'nexo-mode',label:'Estratégia',value:mode,options:[
          {value:'observar',label:'Somente medir'},
          {value:'avisar',label:'Avisar'},
          {value:'assistir',label:'Assistir'},
          {value:'rigoroso',label:'Rigoroso (em validação)'}
        ],onSelect:value=>changeSetting($,{read:()=>mode,write:(v=normalizeMode(value))=>{mode=v;},storeKey:'nexo-mode',label:'Estratégia'})}),
        Button({key:'nexo-notifications',label:`Avisos no painel: ${notifications?'ligados':'desligados'}`,onPress:async()=>{notifications=!notifications;
          controlNotice=await persist($,'nexo-notifications',notifications)?null:'Avisos: alterado nesta sessão, mas não foi salvo para as próximas sessões.';redraw($);}}),
        ...[['compact','Compactação segura de logs'],['focus','Localização de identificadores citados'],['lsp','Navegação semântica LSP quando disponível'],['strictPaging','Rigoroso: paginar buscas extensas'],['readCache','Cache de Read (não reduz tokens; opcional)'],['archive','Arquivar originais por 7 dias (desligado = sem compactação)']].map(([key,label])=>
          Button({key:'nexo-toggle-'+key,label:`${controls[key]?'●':'○'} ${label}`,onPress:()=>setControl($,key,!controls[key],label)})),
        uiText(ui,`Configuração dos hooks: ${configApplied?'aplicada nesta sessão':'não confirmada'}`,true),
        ...(controlNotice?[uiText(ui,controlNotice)]:[]),
        uiText(ui,'Somente medir e Avisar: nenhuma compactação nem contexto extra é enviado ao modelo.',true),
        uiText(ui,'Assistir: compacta logs extensos elegíveis e localiza identificadores citados (uma vez por sessão).',true),
        uiText(ui,'Rigoroso pagina Grep content sem filtros em até 80 resultados iniciais. Recupere os demais via offset/head_limit. Não bloqueia Read.',true),
        uiText(ui,`LSP disponível: ${lspAvailable?'sim':'não confirmado'}. Roteamento apenas para navegação semântica explícita e com posição única; Grep literal permanece Grep.`,true),
      ];
    }
    return Box({flexDirection:'column',padding:1,gap:1,children:[
      heading(ui,'Nexo · painel nativo'),
      tabs,uiText(ui,' '),...body,
    ]});
  });
}
