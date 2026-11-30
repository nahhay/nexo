/* Nexo 0.6.3 — compactação local, determinística e com aviso de perdas.
   FONTE ÚNICA: core/compression.js. As cópias em plugin-code/scripts/compression.cjs
   e extension/compression.js são geradas por dev/tools/sync-core.mjs (teste de consistência).
   Nenhuma chamada de rede, modelo, dependência ou tokenizador externo. Licença: ver LICENSE.md. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.NexoCompression = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MODES = Object.freeze({
    preservar: {label:'Preservar', desc:'Remove redundância óbvia sem cortar exemplos diferentes.'},
    equilibrar: {label:'Equilibrar', desc:'Agrupa repetições e preserva evidências de erros.'},
    resumir: {label:'Resumir', desc:'Mostra amostras e contagens; omite dados e exige revisão.'}
  });
  const ALIASES = Object.freeze({lite:'preservar', full:'equilibrar', ultra:'resumir'});
  const HARD_LIMIT = 2_000_000;
  // Approximation only: count code points without allocating an array for huge logs.
  const estimate = value => {
    const s=String(value??'');if(!s)return 0;
    let chars=s.length,punctuation=0;
    for(let i=0;i<s.length;i++){
      const c=s.charCodeAt(i);
      if(c>=0xD800&&c<=0xDBFF&&i+1<s.length){const next=s.charCodeAt(i+1);if(next>=0xDC00&&next<=0xDFFF)chars--;}
      if(c===123||c===125||c===40||c===41||c===91||c===93||c===60||c===62||c===59||c===61)punctuation++;
    }
    return Math.max(1,Math.ceil(chars/3.7+punctuation/9));
  };
  const normalizeMode = mode => {
    const val = ALIASES[mode] || mode || 'equilibrar';
    if (!MODES[val]) throw new TypeError('Modo inválido: escolha preservar, equilibrar ou resumir.');
    return val;
  };
  const newline = s => s.replace(/\r\n/g,'\n');
  const cleanAnsi = s=>String(s).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
  // Inclui exceções compostas (NullPointerException, ValueError), que \bException\b não reconhecia.
  const ERROR_LINE=/(?:\b(?:FATAL|CRITICAL|ERROR|ERR|FAIL(?:ED|URE)?|Exception|AssertionError|Traceback|Caused by|panic|segfault|erro|falh(?:a|ou)|rejeitado)\b|\b(?:test(?:s)? failed|build failed)\b|\b[A-Za-z_]\w*(?:Error|Exception)\b)/i;
  // Linhas que resumem resultado/código de saída: sempre preservadas, mesmo sem palavra de erro.
  // Ligações entre exceções encadeadas (Python/Java/.NET).
  const CHAIN_LINE=/^\s*(?:During handling of the above exception|The above exception was the direct cause|Caused by:|Suppressed:|\.\.\. \d+ (?:more|common frames omitted)|--- End of inner exception stack trace ---|Inner exception)/i;
  const MAX_CAUSAL_BLOCK=2000;
  const SUMMARY_LINE=/\b(?:exit(?:ed)?\s+(?:with\s+)?(?:code|status)|BUILD (?:SUCCESS|FAILURE|FAILED)|Tests?\s+run:|Test Suites?:|\d+\s+(?:passed|failed|errors?|skipped|failing|passing|pending)\b|npm ERR!|returned non-zero|Process finished)/i;
  // Formato especializado (Maven Surefire/Failsafe): o resultado POR CLASSE com 0 falhas, 0 erros e
  // 0 ignorados é rotina, não resumo obrigatório. Seguem sempre preservados: o total agregado (sem
  // "- in Classe"), classes com Failures/Errors (trazem FAILURE/ERROR) e classes com testes ignorados.
  const SUREFIRE_CLASS_OK=/^(?:\[INFO\]\s+)?Tests run: \d+, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: [\d.,]+ s(?:ec)?\s+-+\s+in\s+[\w.$]+\s*$/;
  // Localização de diagnóstico (arquivo:linha) fora de prefixo de log, ex.: "./main.go:5:2: undefined: x".
  const LOCATION_LINE=/(?:^|\s)(?:[A-Za-z]:)?[\w.\/\\-]*\w\.[A-Za-z]{1,8}(?::\d+){1,2}(?::|\s|,|$)|\(\s*[\w$.]+\.(?:java|kt|scala|py|js|mjs|cjs|ts|tsx|go|rs|cs|rb|php|swift|c|cc|cpp|h):\d+\)/;
  const WARN_LINE=/\b(?:WARN(?:ING)?|AVISO|ADVERTENCIA|ADVERTÊNCIA)\b/i;
  const POSITIVE_STATUS=new Set(['ok','success','successful','healthy','passed','pass','true','ready','completed','complete','200','201','202','204']);
  const NEGATIVE_STATUS=new Set(['error','failed','fail','fatal','critical','failure','exception','unhealthy','rejected','rejeitado','erro','falha','500','502','503','504']);
  function severity(line){const value=cleanAnsi(line);return ERROR_LINE.test(value)?'error':WARN_LINE.test(value)?'warn':'other';}
  const important = line=>severity(line)!=='other';
  const isStackLine=line=>/^(?:\s+(?:at\s+|File\s+"|\.\.\.|\^)|\s*Caused by:|\s*\w+(?:Error|Exception):|\s*--->)/i.test(cleanAnsi(line));
  const logPrefix=/^\s*(?:(?:\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?|\[?\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\]?)[ \t]+)?(?:\[?(?:INFO|DEBUG|TRACE|WARN(?:ING)?|ERROR|ERR|FATAL|CRITICAL|PASS|FAIL|RUN)\]?(?:[: \t]|$)|>\s|✔|✓)/i;
  // Saídas de ferramentas de build/teste/instalação sem nível explícito.
  const toolLine=/^\s*(?:(?:Compiling|Downloading|Downloaded|Collecting|Installing|Installed|Building|Fetching|Resolving|Running|Finished|Checking|Linking|Processing|Preparing|Unpacking|Using cached|Requirement already satisfied|Successfully installed|Progress|Step \d+\/\d+)\b|npm (?:warn|notice|http|info|verb|timing)\b|> Task :|#\d+ |(?:not )?ok \d+\b|\d{1,3}%[ |]|\S+::\S+\s+(?:PASSED|FAILED|SKIPPED|XFAIL|XPASS|ERROR)\b|test\S*\s.*\.\.\.\s+(?:ok|FAIL|ERROR|skipped)\b|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}|={3} (?:RUN|PAUSE|CONT|NAME)\s+\S|-{3} (?:PASS|SKIP|FAIL): \S)/i;
  function isLogLine(line){const value=cleanAnsi(line);return logPrefix.test(value)||toolLine.test(value);}
  // Campos de estado (JSON e colunas CSV). Valores numéricos em texto ("500") contam como números.
  const STATUS_KEY=/^(?:status|state|result|outcome|httpstatus|statuscode|http_status|status_code|http_code|response_code|return_code|exit_code|exitcode|rc|severity|level|log_level|loglevel|health)$/i;
  const asNumber=v=>typeof v==='number'?v:(typeof v==='string'&&/^\s*-?\d{1,4}\s*$/.test(v)?Number(v):NaN);
  const BENIGN_LEVEL=new Set(['info','debug','trace','notice','verbose','fine','0']);
  const BAD_LEVEL=new Set(['error','err','fatal','critical','crit','alert','emerg','emergency','severe']);
  function isBadStatus(key,v){
    const str=String(v??'').trim().toLowerCase();const n=asNumber(v);
    if(NEGATIVE_STATUS.has(str)||BAD_LEVEL.has(str))return true;
    if(/^(?:exit_code|exitcode|return_code|rc)$/i.test(key))return Number.isFinite(n)&&n!==0;
    return Number.isFinite(n)&&n>=400&&n<=599;
  }
  function isProblemRecord(value,depth=0){
    if(depth>16 || value===null || value===undefined)return false;
    if(typeof value==='string')return severity(value)==='error';
    if(!value||typeof value!=='object')return false;
    if(Array.isArray(value))return value.some(v=>isProblemRecord(v,depth+1));
    for(const [key,v] of Object.entries(value)){
      const k=key.toLowerCase();const str=typeof v==='string'?v.trim().toLowerCase():String(v).toLowerCase();
      if(STATUS_KEY.test(k)){
        if(isBadStatus(k,v))return true;
        continue;
      }
      if(/(?:error|exception|fatal|failure|failed|erro|falha)/i.test(k)){
        if(v===null || v===false || v===0 || v==='' || POSITIVE_STATUS.has(str) || str==='false' || str==='null')continue;
        return true;
      }
      if(isProblemRecord(v,depth+1))return true;
    }
    return false;
  }
  function hasAmbiguousStatus(value,depth=0){
    if(depth>16||!value||typeof value!=='object')return false;
    if(Array.isArray(value))return value.some(v=>hasAmbiguousStatus(v,depth+1));
    for(const [key,v] of Object.entries(value)){
      if(STATUS_KEY.test(key)){
        const str=String(v).toLowerCase().trim();const n=asNumber(v);
        if(/^(?:exit_code|exitcode|return_code|rc)$/i.test(key)&&n===0)continue;
        if(!POSITIVE_STATUS.has(str)&&!NEGATIVE_STATUS.has(str)&&!BENIGN_LEVEL.has(str)&&!BAD_LEVEL.has(str)&&!(Number.isFinite(n)&&n>=200&&n<400)&&v!==false&&v!==null&&str!=='')return true;
      } else if(hasAmbiguousStatus(v,depth+1))return true;
    }
    return false;
  }
  // Detecção HEURÍSTICA de credenciais (nunca universal). Ao menor sinal, o Nexo não
  // compacta nem arquiva. Falsos positivos só desativam a economia; são aceitáveis.
  // 1) Nome de chave em qualquer posição do identificador (AWS_SECRET_ACCESS_KEY, db_password, x-api-key...)
  const SECRET_NAME=/(?:^|[^A-Za-z0-9])["']?[\w.-]{0,64}(?:secret|passw(?:or)?d|passwd|\bpwd|senha|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|credential|auth(?:orization)?|session[_-]?id|cookie|signature|conn(?:ection)?[_-]?string|dsn)[\w.-]{0,64}["']?\s*[:=]\s*["']?(?!\s)[^\s"',;}]{6,}/i;
  // 1b) Segmento curto do identificador (DB_PASS, MYSQL_PWD, smtp.pw, MASTER_KEY): só como
  //     segmento inteiro, para não confundir "passo", "bypass" ou "cache_key" com credencial.
  // Quantificadores LIMITADOS (nomes de chave são curtos): mantém a busca linear em linhas
  // gigantes como blobs base64url; sem limite o tempo era quadrático (16 mil chars ≈ 180 ms).
  const SECRET_SEGMENT=/(?:^|[^A-Za-z0-9])["']?(?:[A-Za-z0-9]{1,32}[_.-]){0,6}(?:pass|pwd|pw|psw|pswd|passphrase|(?:master|encryption|signing|secret|app|db|database|jwt|hmac|aes|enc|storage|account)[_.-]?key)(?:[_.-][A-Za-z0-9]{1,32}){0,6}["']?\s*[:=]\s*["']?(?!\s)[^\s"',;}]{6,}/i;
  // 1c) Nome INEQUÍVOCO de senha/chave no FIM do identificador: o nome já basta, então
  //     QUALQUER valor não vazio conta, curto ou com espaços (DB_PASS=12345, DB_PASS="abc 123",
  //     "DB_PASS": "hello world", DB_PWD=short, MASTER_KEY=12345). Com sufixo (pass_rate,
  //     password_length) vale a regra de 6 caracteres acima. pass/pwd/pw isolados exigem um
  //     prefixo (DB_, smtp.): "pass: 10" e "PWD=/" (diretório atual) não são credenciais.
  //     Token só com nome composto inequívoco (access_token, refresh_token, x-auth-token):
  //     "tokens: 5", "max_tokens=1000" e "access_token_ttl=3600" não são credenciais.
  //     Quantificadores limitados: tempo linear, como 1b.
  const SECRET_SHORT=/(?:^|[^A-Za-z0-9])["']?(?:[\w.-]{0,64}(?:secret|passw(?:or)?d|passwd|senha|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|passphrase|(?:access|refresh|auth|bearer|session|api)[_-]?token)|(?:[A-Za-z0-9]{1,32}[_.-]){1,6}(?:pass|pwd|pw|psw|pswd)|(?:[A-Za-z0-9]{1,32}[_.-]){0,6}(?:master|encryption|signing|secret|app|db|database|jwt|hmac|aes|enc|storage|account)[_.-]?key)["']?\s*[:=]\s*["']?[^\s"',;}]/i;
  // Resultado de teste do Go ("--- PASS: TestNome (0.00s)") não é a chave "pass" de uma credencial.
  const GO_TEST_LINE=/^\s*--- (?:PASS|FAIL|SKIP): /;
  // 2) Formatos de valor conhecidos (provedores, JWT, chaves PEM, URL com usuário:senha, cabeçalhos)
  const SECRET_VALUE=new RegExp([
    '-----BEGIN [A-Z ]*PRIVATE KEY-----','\\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\\b',
    '\\b(?:sk-ant-|sk-proj-|sk-|rk_live_|sk_live_|sk_test_|pk_live_|whsec_)[A-Za-z0-9_-]{16,}',
    '\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}','\\bgithub_pat_[A-Za-z0-9_]{20,}','\\bglpat-[A-Za-z0-9_-]{16,}',
    '\\bxox[abposr]-[A-Za-z0-9-]{10,}','\\bAIza[0-9A-Za-z_-]{30,}','\\bya29\\.[0-9A-Za-z_-]{20,}','\\bnpm_[A-Za-z0-9]{30,}',
    '\\beyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}',
    '\\b[a-z][a-z0-9+.-]{0,31}://[^\\s/:@]+:[^\\s/@]{3,}@','\\b(?:Bearer|Basic|Token)\\s+[A-Za-z0-9._~+/=-]{12,}',
    // Opção de senha na linha de comando: qualquer valor (--pass 123); token/segredo: 4 ou mais.
    '(?:^|\\s)--?(?:password|passwd|pass|pwd)[= ](?!-)\\S','(?:^|\\s)--?(?:token|secret|api-key)[= ]\\S{4,}',
    '\\bAccountKey=[A-Za-z0-9+/=]{20,}','\\bSharedAccessSignature\\b'
  ].join('|'));
  // As três regras por nome exigem ':' ou '=': linhas sem esses caracteres nem passam por elas.
  const isSensitive = s => {const t=String(s);return SECRET_VALUE.test(t)||t.split(/\r?\n/).some(line=>(line.includes('=')||line.includes(':'))&&(SECRET_NAME.test(line)||SECRET_SHORT.test(line)||(!GO_TEST_LINE.test(line)&&SECRET_SEGMENT.test(line))));};
  const codeLike = s => /^\s*(?:```|~~~|package\s+[\w.]+\s*;|(?:public|private|protected)\s+(?:class|interface|enum|record)|import\s+[\w.]+\s*;|#include\s*[<"]|(?:async\s+)?function\s+\w+\s*\(|(?:const|let)\s+\w+\s*=|def\s+\w+\s*\()/m.test(s);
  function parseDelimited(text,separator=',') {
    if(typeof text!=='string'||text.length>HARD_LIMIT)return null;
    const rows=[],sourceLines=[];let row=[],cell='',quoted=false,closed=false,physical=1,rowStart=1;
    for(let i=0;i<text.length;i++){
      const c=text[i];
      if(quoted){
        if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else {quoted=false;closed=true;}}
        else {cell+=c;if(c==='\n')physical++;else if(c==='\r'&&text[i+1]!=='\n')physical++;}
      }else if(c==='"'){
        if(cell!==''||closed)return null;
        quoted=true;
      }else if(c===separator){row.push(cell);cell='';closed=false;}
      else if(c==='\n'||c==='\r'){
        if(c==='\r'&&text[i+1]==='\n')i++;
        row.push(cell);rows.push(row);sourceLines.push(rowStart);
        if(rows.length>16000)return null;
        row=[];cell='';closed=false;physical++;rowStart=physical;
      }else{
        if(closed && c!==' ' && c!=='\t')return null;
        cell+=c;
      }
    }
    if(quoted)return null;
    if(cell!==''||row.length){row.push(cell);rows.push(row);sourceLines.push(rowStart);}
    if(rows.length<4||rows[0].length<2)return null;
    const col=rows[0].length;
    // A broken schema is not safe to present as a coherent table.
    if(rows.some(r=>r.length!==col))return null;
    Object.defineProperty(rows,'sourceLines',{value:sourceLines,enumerable:false});
    return rows;
  }
  function detect(source) {
    const s = String(source||'').trim();
    if(!s)return 'empty';
    if(/^(?:diff --git\s|@@ -\d|--- a\/|\+\+\+ b\/)/m.test(s))return 'diff';
    if(codeLike(s))return 'code';
    if(s.includes('\n')&&isLogLine(s.split(/\r?\n/,1)[0]))return 'log';
    if(/^(?:\{|\[\s*(?:\{|\[|\"|-?\d|true\b|false\b|null\b|\]))/.test(s)) {try {JSON.parse(s);return 'json';}catch {return 'unknown-structured';}}
    if(parseDelimited(s, '\t'))return 'tsv';
    if(parseDelimited(s, ','))return 'csv';
    const lines=s.split(/\r?\n/);
    const logCount=lines.filter(isLogLine).length;
    if(lines.length>=5 && (logCount>=Math.min(4,Math.ceil(lines.length/3)) || (important(s)&&lines.length>8)))return 'log';
    return 'text';
  }
  function joinOmissions(lines, keep, label) {
    const result=[];let skipped=0;
    for(let i=0;i<lines.length;i++){
      if(!keep.has(i)){skipped++;continue;}
      if(skipped){result.push(`[NEXO: ${skipped} ${label==='linha'?'linha(s) omitida(s)':'bloco(s) omitido(s)'}]`);skipped=0;}
      result.push(lines[i]);
    }
    if(skipped)result.push(`[NEXO: ${skipped} ${label==='linha'?'linha(s) omitida(s)':'bloco(s) omitido(s)'}]`);
    return {text:result.join('\n'),omitted:lines.length-keep.size};
  }
  function logCompact(s,mode){
    const lines=newline(s).split('\n');
    if(lines.length<18)return {text:s,omitted:0,summary:'Log curto: nenhum corte necessário.'};
    if(mode==='preservar'){
      let repeated=0;const out=[];
      for(let i=0;i<lines.length;){let j=i+1;while(j<lines.length&&lines[j]===lines[i])j++;
        const count=j-i;out.push(lines[i]);
        if(count>2&&!important(lines[i])){out.push(`[NEXO: linha idêntica repetida ${count-1} vezes]`);repeated+=count-1;}
        else for(let k=1;k<count;k++)out.push(lines[i]);i=j;
      }
      return {text:out.join('\n'),omitted:repeated,summary:'Apenas linhas idênticas consecutivas agrupadas.'};
    }
    const keep=new Set(),head=mode==='equilibrar'?7:3,tail=mode==='equilibrar'?7:3;
    for(let i=0;i<Math.min(head,lines.length);i++)keep.add(i);
    for(let i=Math.max(0,lines.length-tail);i<lines.length;i++)keep.add(i);
    let errors=0,warnings=0;
    const errorPositions=[],warnPositions=[],mustKeep=[];
    for(let i=0;i<lines.length;i++){
      const sev=severity(lines[i]);
      if(sev==='error'){
        errors++;errorPositions.push(i);keep.add(i);if(i>0)keep.add(i-1);
        // Bloco causal INTEIRO: pilha, "Caused by", "... N more", encadeamentos do Python
        // e linhas indentadas, até o primeiro delimitador confiável (linha não relacionada).
        // Sem limite fixo de quadros (auditoria B2); bloco gigantesco => original preservado.
        let j=i+1;
        for(;j<lines.length;j++){
          const next=cleanAnsi(lines[j]);
          if(j===i+1&&!isLogLine(lines[j])&&next.trim()){keep.add(j);continue;}
          if(!isStackLine(lines[j])&&!/^\s+\S/.test(next)&&!CHAIN_LINE.test(next))break;
          keep.add(j);
        }
        if(j-i>MAX_CAUSAL_BLOCK)return {text:s,omitted:0,summary:'Original preservado: bloco causal extenso demais para resumir com segurança.'};
        if(i+1<lines.length)keep.add(i+1);
      }else if(sev==='warn'){warnings++;warnPositions.push(i);}
      else{
        const value=cleanAnsi(lines[i]);
        // Teste ignorado (Go "--- SKIP:") é informação de resultado: preservado como os resumos.
        if((SUMMARY_LINE.test(value)&&!SUREFIRE_CLASS_OK.test(value.trim()))||/^\s*--- SKIP: /.test(value)||CHAIN_LINE.test(value)||(!isLogLine(lines[i])&&LOCATION_LINE.test(value))){mustKeep.push(i);keep.add(i);}
      }
    }
    // Never silently truncate an unbounded set of critical records.
    if(errors>180||mustKeep.length>240)return {text:s,omitted:0,summary:`${errors} erros críticos e ${mustKeep.length} linhas de resumo/localização: original preservado por segurança.`};
    const budget=mode==='equilibrar'?24:10;
    for(const i of warnPositions.slice(0,budget)){keep.add(i);if(i+1<lines.length)keep.add(i+1);}
    if(warnPositions.length>budget)for(const i of warnPositions.slice(-Math.min(3,budget)))keep.add(i);
    // A final summary can be critical even without a keyword.
    for(let i=Math.max(0,lines.length-5);i<lines.length;i++)keep.add(i);
    const result=joinOmissions(lines,keep,'linha');
    if(!errorPositions.every(i=>keep.has(i))||!mustKeep.every(i=>keep.has(i)))return {text:s,omitted:0,summary:'Original preservado: erro crítico poderia ser omitido.'};
    const retainedWarnings=warnPositions.filter(i=>keep.has(i)).length;
    result.text=`[NEXO: prévia parcial de log (${lines.length} linhas, ${result.omitted} omitidas); erros ${errors}/${errors} e avisos ${retainedWarnings}/${warnings} mantidos]\n`+result.text;
    result.errors=errors;
    result.summary=`${lines.length} linhas; ${errors} erros preservados; ${warnings} avisos (${warnings-retainedWarnings} omitidos); ${result.omitted} linhas omitidas.`;
    return result;
  }
  function jsonCompact(s,mode){
    const data=JSON.parse(s);
    if(mode==='preservar')return {text:s,omitted:0,summary:'JSON preservado integralmente.'};
    const number=mode==='equilibrar'?9:3;
    if(Array.isArray(data)){
      if(data.length<=number*2)return {text:s,omitted:0,summary:'Matriz pequena: preservada.'};
      const selected=new Set();for(let i=0;i<Math.min(number,data.length);i++)selected.add(i);
      for(let i=Math.max(number,data.length-number);i<data.length;i++)selected.add(i);
      const errors=[],ambiguous=[];
      for(let i=0;i<data.length;i++){if(isProblemRecord(data[i]))errors.push(i);else if(hasAmbiguousStatus(data[i]))ambiguous.push(i);}
      if(errors.length+ambiguous.length>180)return {text:s,omitted:0,summary:'Original preservado: muitos registros críticos ou ambíguos.'};
      for(const i of [...errors,...ambiguous])selected.add(i);
      const indexes=[...selected].sort((a,b)=>a-b);
      if(errors.some(i=>!selected.has(i)))return {text:s,omitted:0,summary:'Original preservado: erro fora da amostra.'};
      const rows=indexes.map(i=>({indice:i,valor:data[i]}));
      const keys=[...new Set(data.slice(0,50).filter(x=>x&&typeof x==='object'&&!Array.isArray(x)).flatMap(x=>Object.keys(x)))].slice(0,30);
      const omitted=data.length-rows.length;
      const text=`[NEXO: amostra PARCIAL de JSON; NÃO é JSON válido; ${omitted} itens omitidos; erros críticos ${errors.length}/${errors.length} preservados; estados ambíguos ${ambiguous.length} preservados]\nTotal de itens: ${data.length}\nCampos observados: ${keys.join(', ')||'(sem campos)'}\nAmostra com índices originais:\n${JSON.stringify(rows,null,2)}`;
      return {text,omitted,summary:`${data.length} itens; ${omitted} omitidos; ${errors.length} registros problemáticos preservados.`};
    }
    if(!data||typeof data!=='object')return {text:s,omitted:0,summary:'Valor escalar preservado.'};
    const entries=Object.entries(data);if(entries.length<=number*2)return {text:s,omitted:0,summary:'Objeto pequeno: preservado.'};
    const selected=new Set(entries.slice(0,number).map(([k])=>k));
    const critical=entries.filter(([k,v])=>isProblemRecord({[k]:v})||isProblemRecord(v)||hasAmbiguousStatus({[k]:v}));
    if(critical.length>180)return {text:s,omitted:0,summary:'Original preservado: excesso de campos críticos.'};
    for(const [k] of critical)selected.add(k);
    const sampled=Object.fromEntries(entries.filter(([k])=>selected.has(k)));
    const omitted=entries.length-selected.size;
    return {text:`[NEXO: resumo PARCIAL de objeto JSON; NÃO é JSON válido; ${omitted} propriedades omitidas; campos críticos ${critical.length}/${critical.length} preservados]\nPropriedades (${entries.length}): ${entries.map(([k])=>k).join(', ')}\nAmostra:\n${JSON.stringify(sampled,null,2)}`,omitted,summary:`${entries.length} propriedades; ${omitted} omitidas; ${critical.length} críticas preservadas.`};
  }
  function delimitedCompact(s,mode,separator){
    const rows=parseDelimited(s,separator);if(!rows)return {text:s,omitted:0,summary:'Tabela não identificada com segurança.'};
    if(mode==='preservar')return {text:s,omitted:0,summary:'Tabela preservada (ordem e registros).'};
    const header=rows[0],body=rows.slice(1),count=mode==='equilibrar'?9:3;
    if(body.length<=count*2)return {text:s,omitted:0,summary:'Tabela pequena: preservada.'};
    const ids=new Set();for(let i=0;i<Math.min(count,body.length);i++)ids.add(i);
    for(let i=Math.max(count,body.length-count);i<body.length;i++)ids.add(i);
    // Classificação por COLUNA (auditoria B3): status/status_code/severity/error... com
    // valores numéricos ("500"), além de palavras de erro em qualquer célula.
    // Estados desconhecidos em colunas de status também são preservados.
    const errors=[],ambiguous=[];
    for(let i=0;i<body.length;i++){
      const record=Object.fromEntries(header.map((h,c)=>[String(h).trim(),body[i][c]]));
      if(body[i].some(v=>severity(v)==='error')||isProblemRecord(record))errors.push(i);
      else if(hasAmbiguousStatus(record))ambiguous.push(i);
    }
    if(errors.length+ambiguous.length>180)return {text:s,omitted:0,summary:'Original preservado: excesso de registros críticos ou ambíguos.'};
    for(const i of [...errors,...ambiguous])ids.add(i);
    const entries=[...ids].sort((a,b)=>a-b).map(i=>({linha:rows.sourceLines[i+1],registro:i+2,valores:body[i]}));
    const omitted=body.length-entries.length;
    const text=`[NEXO: amostra PARCIAL de ${separator===','?'CSV':'TSV'}; NÃO é tabela íntegra; ${omitted} registros omitidos; erros críticos ${errors.length}/${errors.length} e estados ambíguos ${ambiguous.length} preservados]\nCabeçalhos: ${JSON.stringify(header)}\nTotal de registros: ${body.length}\nAmostras (linha física original e número de registro):\n${entries.map(r=>`linha ${r.linha} (registro ${r.registro}): ${JSON.stringify(r.valores)}`).join('\n')}`;
    return {text,omitted,summary:`${body.length} registros; ${omitted} omitidos; ${errors.length} registros críticos preservados.`};
  }
  function proseCompact(s,mode){
    if(mode==='preservar'){
      const t=s.replace(/[\t ]+$/gm,'').replace(/\n{4,}/g,'\n\n\n');
      return {text:t,omitted:0,summary:'Somente espaços redundantes removidos.'};
    }
    const paras=s.split(/\n\s*\n/),seen=new Map(),out=[],dupes=[];
    for(let i=0;i<paras.length;i++){
      const p=paras[i].trim();const key=p.toLocaleLowerCase().replace(/\s+/g,' ');
      if(key.length>=60 && seen.has(key)){dupes.push(i+1);continue;}
      if(key.length>=60)seen.set(key,i+1);out.push(p);
    }
    let result=out.join('\n\n');
    if(dupes.length)result+=`\n\n[NEXO: ${dupes.length} parágrafo(s) repetido(s) literalmente omitido(s); posições: ${dupes.slice(0,20).join(', ')}]`;
    if(mode==='equilibrar')return {text:result,omitted:dupes.length,summary:`${dupes.length} parágrafo(s) duplicado(s) omitido(s).`};
    // Resumos determinísticos não inferem importância sem modelo: mantém títulos e limites explícitos.
    const paragraphs=result.split(/\n\s*\n/);
    if(paragraphs.length<14)return {text:result,omitted:dupes.length,summary:'Texto curto, sem resumo estrutural confiável.'};
    const keep=new Set([...Array(4).keys()]);for(let i=Math.max(4,paragraphs.length-3);i<paragraphs.length;i++)keep.add(i);
    for(let i=0;i<paragraphs.length;i++)if(/^\s*(?:#{1,6}\s|(?:objetivo|requisitos?|restri[cç][oõ]es|conclus[aã]o|aten[cç][aã]o|importante)\b)/im.test(paragraphs[i]))keep.add(i);
    const lines=joinOmissions(paragraphs,keep,'bloco');
    return {text:lines.text,omitted:dupes.length+lines.omitted,summary:`${dupes.length} duplicações e ${lines.omitted} bloco(s) de texto omitidos. Verifique as perdas.`};
  }
  function compress(input,{mode='equilibrar'}={}){
    const s=String(input??''),m=normalizeMode(mode),format=detect(s);
    const before=estimate(s);
    const base={mode:m,format,before,after:before,saved:0,changed:false,text:s,omitted:0,ratio:0,
      lossless:true,strategy:'Nenhuma transformação necessária.',warnings:[],reason:'Nenhuma redução aplicável.'};
    if(!s.trim())return {...base,reason:'Entrada vazia.'};
    if(s.length>HARD_LIMIT)return {...base,reason:'Entrada acima do limite local de segurança (2 MB).'};
    if(isSensitive(s))return {...base,sensitive:true,reason:'Possíveis segredos detectados. O Nexo não processou este conteúdo; revise antes de compartilhar.',warnings:['Possível conteúdo sensível.']};
    if(['code','diff','unknown-structured'].includes(format))return {...base,reason:'Código ou diff preservado. Alterações automáticas poderiam prejudicar a correção.'};
    let result;
    try{
      if(format==='log')result=logCompact(s,m);
      else if(format==='json')result=jsonCompact(s,m);
      else if(format==='csv'||format==='tsv')result=delimitedCompact(s,m,format==='csv'?',':'\t');
      else result=proseCompact(s,m);
    }catch{return {...base,reason:'Não foi possível interpretar o formato sem risco.'};}
    const after=estimate(result.text);
    // Never return a 'compact' result longer than input. It adds no value.
    if(result.text===s || after>=before)return {...base,reason:result.summary||'Nenhum corte útil detectado.'};
    const changed=true;
    const lossless= result.omitted===0 && (format==='text' || (format==='log'&&m==='preservar'));
    return {...base,text:result.text,after,saved:before-after,ratio:before?((before-after)/before):0,
      changed,omitted:result.omitted,errors:Number.isSafeInteger(result.errors)?result.errors:null,lossless,strategy:result.summary,reason:result.summary,
      warnings:result.omitted>0?['O resultado é parcial. Mantenha o original para recuperar detalhes.']:[]};
  }
  function opportunity(source){
    const text=String(source||'');
    const balanced=compress(text,{mode:'equilibrar'});const format=balanced.format;
    const significant=balanced.changed && balanced.saved>=80 && balanced.ratio>=0.12;
    return {format,significant,approxBefore:balanced.before,approxAfter:balanced.after,
      possibleReduction:significant?balanced.ratio:0,reason:significant?balanced.strategy:
      balanced.reason, mode:'equilibrar', actionable:significant && !['code','diff'].includes(format)};
  }
  return {MODES,estimate,detect,important,severity,isLogLine,isProblemRecord,hasAmbiguousStatus,isSensitive,parseDelimited,compress,opportunity,normalizeMode};
});
