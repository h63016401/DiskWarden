'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {spawn}=require('node:child_process');

// The main process chooses the executable and vocabulary. No shell or
// renderer-controlled executable path. One worker per operation, not per file.
const binary='diskwarden-native.exe';
const exe=__dirname.includes('app.asar'+path.sep)
  ? path.join(path.dirname(path.dirname(path.dirname(__dirname))),binary)
  : path.resolve(__dirname,'../../native/target/release',binary);
function worker(cancel,mode='read'){
  if(process.platform!=='win32' || !fs.existsSync(exe)) return null;
  const child=spawn(exe,mode==='reviewed-cache'?['--reviewed-cache']:[],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  let pending,buffer='',closed=false;
  function close(){
    if(closed) return;
    closed=true;
    pending?.(undefined);
    child.stdin.destroy();
    child.kill();
  }
  child.once('exit',close);
  child.once('error',close);
  child.stdin.on('error',close);
  child.stdout.on('error',close);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    buffer+=chunk;
    if(buffer.length>48*1024*1024) return close();
    if(!buffer.endsWith('\n')) return;
    try{pending?.(JSON.parse(buffer));}catch{close();}
    buffer='';
  });
  function request(op,fields,timeout=30000){
    if(closed || pending || cancel?.cancelled) return Promise.resolve(undefined);
    return new Promise(resolve=>{
      const timer=setTimeout(close,timeout);
      const poll=cancel && setInterval(()=>{if(cancel.cancelled) close();},125);
      pending=value=>{
        clearTimeout(timer);
        if(poll) clearInterval(poll);
        pending=null;
        resolve(value);
      };
      child.stdin.write(JSON.stringify({...fields,op,v:1})+'\n');
    });
  }
  return {request,close};
}
async function once(op,fields,timeout){
  const w=worker();
  try{return await w?.request(op,fields,timeout);}
  finally{w?.close();}
}
async function entries(w,dir){
  const result=await w?.request('directory',{path:dir});
  if(result?.blocked) throw Error('directory redirected');
  if(!Array.isArray(result)) return fs.promises.readdir(dir,{withFileTypes:true});
  return result.map(({name,flags,info,project})=>{
    if(!name || name==='.' || name==='..' || /[\\/:]/.test(name) || !Number.isInteger(flags)) throw Error('invalid entry');
    let nativeStat;
    if(info){
      const [size,allocated,mtimeMs,nlink,id]=info;
      if([size,allocated,mtimeMs,nlink].every(Number.isSafeInteger)&&nlink>0 && /^\d+:\d+$/.test(id)){
        const [dev,ino]=id.split(':');
        nativeStat={size,blocks:allocated/512,mtimeMs,nlink:BigInt(nlink),dev,ino,isFile:()=>true};
      }
    }
    return {name,nativeStat,project,isSymbolicLink:()=>!!(flags&0x400),isDirectory:()=>!!(flags&16),isFile:()=>!(flags&16)};
  });
}
let latest='unknown';
function engine(value){
  if(['rust','fallback','unavailable'].includes(value))latest=value;
  return latest;
}
module.exports={exe,worker,once,entries,engine};
