'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const source=path.join(root,'desktop','target','preview');
const folder=path.join(root,'dist','preview-bin');
fs.mkdirSync(folder,{recursive:true});
const files=['diskwarden-preview.exe'];
const dll='WebView2Loader.dll';
if(fs.existsSync(path.join(source,dll)))files.push(dll);
else if(fs.existsSync(path.join(folder,dll)))throw Error('Unexpected stale WebView2 loader in preview-bin');
for(const name of files){
  const file=path.join(source,name),target=path.join(folder,name);
  const bytes=fs.readFileSync(file);
  if(bytes.toString('ascii',0,2)!=='MZ')throw Error('Expected a Windows executable');
  fs.copyFileSync(file,target);
  if(!bytes.equals(fs.readFileSync(target)))throw Error('Copy mismatch');
}
const version=require('../desktop/tauri.conf.json').version;
const zip='DiskWarden-Preview-'+version+'-x64.zip';
const target=path.join(root,'dist',zip);
execFileSync(path.join(process.env.SystemRoot,'System32','tar.exe'),['-a','-cf',target,'-C',folder,...files],{windowsHide:true});
const sha=createHash('sha256').update(fs.readFileSync(target)).digest('hex');
fs.writeFileSync(target+'.sha256',sha+'  '+zip+'\n');
console.log('Tauri companion verified and archived',zip,sha);
