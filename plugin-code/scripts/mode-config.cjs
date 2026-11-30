'use strict';
// Configuração local e ATÔMICA por sessão; aceita apenas tipos/valores conhecidos.
// O Mod não executa comandos arbitrários nem altera as configurações do Claude.
// Uso: node mode-config.cjs <hash20> <modo> <compact> <focus> <lsp> <readCache> [archive] (0|1)
const fs=require('node:fs');
const path=require('node:path');
const {ROOT,MODES}=require('./agent-core.cjs');
const {writeAtomic}=require('./file-lock.cjs');
function validate(args){
 const [hash,mode,compact,focus,lsp,readCache,archive='1']=args;
 if(!/^[a-f0-9]{20}$/.test(hash||''))throw Error('Hash inválido');
 if(!MODES.includes(mode))throw Error('Modo inválido');
 if([compact,focus,lsp,readCache,archive].some(x=>x!=='0'&&x!=='1'))throw Error('Opção inválida');
 return {hash,config:{version:2,mode,compact:compact==='1',focus:focus==='1',lsp:lsp==='1',readCache:readCache==='1',archive:archive==='1'}};
}
function save(args){
 const {hash,config}=validate(args);
 fs.mkdirSync(ROOT,{recursive:true,mode:0o700});
 writeAtomic(path.join(ROOT,'config-'+hash+'.json'),JSON.stringify(config));
 return config;
}
if(require.main===module){try{save(process.argv.slice(2));console.log('{"applied":true}');}
 catch(e){console.error('Configuração recusada:',e.message);process.exitCode=2;}}
module.exports={validate,save};
