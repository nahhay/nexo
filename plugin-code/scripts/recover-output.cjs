'use strict';
// Recuperação sob demanda de um trecho de saída Bash/PowerShell compactada.
// Apenas arquivos próprios de ~/.nexo/raw; nunca aceita caminho arbitrário.
const fs=require('node:fs');const path=require('node:path');const os=require('node:os');
const HOME=(process.env.NEXO_HOME?path.resolve(process.env.NEXO_HOME):path.join(os.homedir(),'.nexo')),RAW_ROOT=path.join(HOME,'raw');
const ID=/^\d{13}-[a-f0-9]{10}\.txt$/;
function recover(id,{start=1,limit=80}={}) {
 if(typeof id!=='string'||!ID.test(id))throw Error('Identificador não reconhecido');
 if(!Number.isSafeInteger(start)||start<1||start>1000000||!Number.isSafeInteger(limit)||limit<1||limit>200)throw Error('Intervalo inválido');
 for(const dir of [HOME,RAW_ROOT]){const info=fs.lstatSync(dir);if(!info.isDirectory()||info.isSymbolicLink())throw Error('Pasta de arquivamento não confiável');}
 const p=path.join(RAW_ROOT,id);
 const lst=fs.lstatSync(p);if(!lst.isFile()||lst.isSymbolicLink()||lst.size>3*1024*1024)throw Error('Saída indisponível ou alterada');
 const parent=fs.realpathSync(RAW_ROOT),actual=fs.realpathSync(p);
 if(path.dirname(actual)!==parent)throw Error('Fora da pasta de resultados');
 // O_NOFOLLOW prevents symlink substitution between path checks and the file read on POSIX.
 const fd=fs.openSync(p,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let body;
 try{const st=fs.fstatSync(fd);if(!st.isFile()||st.size>3*1024*1024||st.ino!==lst.ino||st.dev!==lst.dev)throw Error('Arquivo foi alterado durante a verificação');
   // O Nexo nunca regrava um original: gravação posterior ao arquivamento (data no próprio id) = conteúdo
   // alterado por terceiros; servi-lo como "trecho fiel" seria falso. Margem para a própria escrita.
   if(st.mtimeMs>Number(id.slice(0,13))+60_000)throw Error('Saída alterada após o arquivamento: recuperação recusada');
   body=fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}
 const rows=body.split(/\r?\n/);
 const selected=rows.slice(start-1,start-1+limit).map((s,i)=>`${start+i}: ${s}`);
 return {id,start,limit,returned:selected.length,totalLines:rows.length,hasMore:start-1+selected.length<rows.length,
  text:selected.join('\n'),warning:'Trecho fiel do resultado original preservado; nenhum resumo foi aplicado.'};
}
if(require.main===module){try{
 const [id,start,limit,sessionHash]=process.argv.slice(2);
 const result=recover(id,{start:Number(start),limit:Number(limit)});
 // Métrica de integridade: quantas vezes o original precisou ser consultado.
 try{require('./agent-core.cjs').record({sessionHash},'raw_recovery',{count:result.returned});}catch{}
 process.stdout.write(JSON.stringify(result)+'\n');
}catch(err){// mensagens do sistema trazem o caminho completo: só o código sai
 process.stderr.write((err.code==='ENOENT'?'Saída indisponível: removida, expirada ou nunca arquivada':err.code?`Falha de leitura do original (${err.code})`:err.message)+'\n');process.exitCode=2;}}
module.exports={recover};
