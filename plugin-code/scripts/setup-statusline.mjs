#!/usr/bin/env node
// Explicit opt-in for the Nexo status line. Never changes settings without --apply.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {fileURLToPath} from 'node:url';
const args=new Set(process.argv.slice(2));
const script=path.join(path.dirname(fileURLToPath(import.meta.url)),'statusline.cjs');
const command=`"${process.execPath.replace(/\\/g,'/')}" "${script.replace(/\\/g,'/')}"`;
const settingsFile=path.join(os.homedir(),'.claude','settings.json');
let settings={};
try{settings=JSON.parse(fs.readFileSync(settingsFile,'utf8'));}catch(e){if(e.code!=='ENOENT'){console.error('O arquivo de configurações não é JSON válido. Nenhuma alteração realizada.');process.exit(1);}}
const existing=settings.statusLine;
if(args.has('--apply')){
 if(existing&&!args.has('--replace')){console.error('Já existe outra statusLine. Para substituí-la, use --apply --replace (será criado um backup).');process.exit(1);}
 fs.mkdirSync(path.dirname(settingsFile),{recursive:true});
 if(fs.existsSync(settingsFile)){
  const backup=settingsFile+'.nexo-backup-'+Date.now();fs.copyFileSync(settingsFile,backup);console.log('Backup:',backup);
 }
 settings.statusLine={type:'command',command};
 fs.writeFileSync(settingsFile,JSON.stringify(settings,null,2)+'\n',{encoding:'utf8',mode:0o600});
 console.log('Nexo statusLine configurada:',settingsFile);
 console.log('O recurso só recebe métricas quando o Claude Code fornece dados de uma sessão real.');
}else{
 console.log('Prévia — nenhuma configuração foi modificada.');
 console.log('Arquivo:',settingsFile);
 console.log('statusLine atual:',existing?'já existe':'ausente');
 console.log(JSON.stringify({statusLine:{type:'command',command}},null,2));
 console.log('Para ativar: node plugin-code/scripts/setup-statusline.mjs --apply');
}
