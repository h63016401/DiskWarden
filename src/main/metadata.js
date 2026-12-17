'use strict';
const native=require('./native');
const fs=(process.versions.electron?require('original-fs'):require('node:fs')).promises;

function decode(row){
  if(row?.skip && Number.isSafeInteger(row.flags)) return {blocked:true,flags:row.flags};
  if(row?.dir===true) return {isSymbolicLink:()=>false,isFile:()=>false,isDirectory:()=>true};
  if(!Array.isArray(row)||row.length!==6) return null;
  const [dev,ino,size,mtime,ctime,nlink]=row;
  if(![dev,size,nlink].every(n=>Number.isSafeInteger(n)&&n>=0)||nlink<1||!/^[1-9]\d*$/.test(ino)||
     ![mtime,ctime].every(t=>typeof t==='string' && /^-?\d{1,23}$/.test(t))) return null;
  return {dev:BigInt(dev),ino:BigInt(ino),size:BigInt(size),mtimeNs:BigInt(mtime),ctimeNs:BigInt(ctime),
    mtimeMs:BigInt(mtime)/1000000n,nlink:BigInt(nlink),isSymbolicLink:()=>false,isDirectory:()=>false,isFile:()=>true};
}

// Per-operation reader. A denied row stays denied. Only the absence of
// the whole protocol at startup selects the original Node implementation.
function createReader(signal){
  let worker,checked=false;
  async function batch(paths){
    signal?.throwIfAborted();
    if(!paths.length)return [];
    if(paths.length>512) throw Error('metadata batch too large');
    if(!checked){
      checked=true;
      worker=native.worker(signal && {get cancelled(){return signal.aborted;}});
      const caps=await worker?.request('capabilities',{});
      if(!caps?.metadata || caps.protocol!==1){worker?.close();worker=null;}
    }
    if(!worker){
      return Promise.all(paths.map(p=>fs.lstat(p,{bigint:true}).catch(()=>null)));
    }
    const rows=await worker.request('metadata',{paths});
    signal?.throwIfAborted();
    if(!Array.isArray(rows)||rows.length!==paths.length)throw Error('incomplete metadata');
    return rows.map(decode);
  }
  return {batch,close:()=>worker?.close()};
}
module.exports={createReader};
