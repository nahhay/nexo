'use strict';
// Planeja otimizações sem modificar código, instruções ou configuração Claude.
// Nunca aciona um modelo. Não garante economia de tokens.
const fs=require('node:fs');
const path=require('node:path');
const {audit}=require('./instruction-audit.cjs');
const {readIndex,buildIndex}=require('./context.cjs');
function plan(root,{refreshIndex=false}={}){
 const base=path.resolve(root);
 let indexRefresh=null;
 if(refreshIndex)indexRefresh=buildIndex(base);
 const a=audit(base),idx=readIndex(base);
 const files=Object.keys(idx?.files||{});
 const exts=new Map();for(const f of files){const ext=path.extname(f).toLowerCase();exts.set(ext,(exts.get(ext)||0)+1);}
 const suggestions=[];
 if(!idx)suggestions.push({kind:'index',priority:'alta',action:'Criar índice local uma vez; consultas seguintes reutilizam metadados.',automatic:false});
 else suggestions.push({kind:'index',priority:'baixa',action:`Índice local disponível (${files.length} arquivos).`,automatic:true});
 for(const issue of a.warnings)if(issue.type==='duplicate-content')suggestions.push({kind:'duplicate',priority:'media',action:'Revisar instruções duplicadas sem remover nenhuma automaticamente.',automatic:false,count:issue.files.length});
 if(a.warnings.some(x=>x.type==='large-claude-md'||x.type==='large-instructions'))suggestions.push({kind:'instructions',priority:'media',action:'Revisar instruções longas com aprovação humana.',automatic:false});
 const lspHints=[['.java','jdtls'],['.ts','typescript'],['.tsx','typescript'],['.js','typescript'],['.py','pyright']].filter(([ext])=>exts.has(ext));
 if(lspHints.length)suggestions.push({kind:'lsp',priority:'alta',action:'Preferir navegação LSP para símbolos quando houver servidor instalado e ativo; caso contrário manter busca textual.',automatic:false,languages:[...new Set(lspHints.map(([,name])=>name))]});
 return {indexFiles:files.length,...(indexRefresh?{indexRefresh:{total:indexRefresh.total,updated:indexRefresh.updated,unchanged:indexRefresh.unchanged,limited:indexRefresh.limited}}:{}),instructions:{files:a.scanned,duplicates:a.duplicates.length,estimatedTextTokens:a.totalEstimatedTextTokens,warnings:a.warnings.length},suggestions,
  disclaimer:'Plano local, sem alteração do contexto já enviado e sem alegação de economia comprovada.'};
}
if(require.main===module){try{process.stdout.write(JSON.stringify(plan(process.argv[2]||process.cwd(),{refreshIndex:process.argv.includes('--refresh-index')}))+'\n');}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={plan};
