'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const native=require('./native');
const nativeTargets=new Set(['browser.chrome','browser.edge','win.shadercache','dev.npm','dev.yarn','dev.pip','dev.uv','dev.nuget.http','dev.go.build']);

// Only the main process holds the file list. The renderer returns target IDs,
// never paths or file identities. A new scan creates new object keys.
const manifests=new WeakMap();
function supported(spec){
  return !spec.needsAdmin && !spec.special && !!(spec.dir || spec.dirs) &&
    (spec.group==='dev' || spec.risk==='safe' && (!spec.group || spec.group==='windows'));
}
function fingerprint(stat){
  return createHash('sha256').update([stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs,stat.nlink].join(':')).digest('base64');
}
function remember(item,records){
  if(!item || !records || item.partial) return item;
  if(records.length!==item.files) throw Error('Incomplete file manifest');
  manifests.set(item,records);
  item.fileReview=true;
  return item;
}
async function unchangedRoot(dir){
  try{
    const actual=await fs.realpath(dir);
    const st=await fs.lstat(dir);
    return st.isDirectory() && !st.isSymbolicLink() && actual.toLowerCase()===path.resolve(dir).toLowerCase();
  }catch{return false;}
}

// Send only single-use, main-process-owned membership records. A transport
// failure stops this batch: the last operation may already have committed.
async function nativeRemoval(id,roots,entries,progress){
  const worker=native.worker(null,'reviewed-cache');
  if(!worker)return {ok:false,freed:0,noteKey:'review.stale'};
  const total={removed:0,freed:0,locked:0,changed:0};
  let failed=false;
  try{
    for(let start=0;start<entries.length;start+=128){
      progress?.(start,entries.length);
      const rows=[];
      for(const [file,stamp] of entries.slice(start,start+128)){
        const index=roots.findIndex(root=>file.startsWith(root+path.sep));
        if(index<0){total.changed++;continue;}
        rows.push([index,file.slice(roots[index].length+1),Buffer.from(stamp,'base64').toString('hex')]);
      }
      if(!rows.length)continue;
      const reply=await worker.request('removeReviewed',{target:id,rows});
      if(!reply||!Object.keys(total).every(k=>Number.isSafeInteger(reply[k])&&reply[k]>=0)||
          reply.removed+reply.changed+reply.locked!==rows.length){
        failed=true;
        break;
      }
      for(const key of Object.keys(total))total[key]+=reply[key];
    }
  }finally{worker.close();}
  const {removed,changed,locked,freed}=total;
  return {engine:'rust',ok:!failed&&(removed>0||!locked),freed,skippedOnly:!failed&&!removed&&!locked,
    noteKey:failed?'repair.interrupted':locked||changed?'clean.removedSkipped':'clean.removed',
    noteVars:{n:removed,skipped:changed+locked,changed,locked}};
}

async function removeReviewed(item,roots,filter,progress){
  const entries=manifests.get(item);
  if(!entries || item.partial || !entries.length) return {ok:false,freed:0,noteKey:'review.stale'};
  manifests.delete(item);
  if(process.platform==='win32'&&!filter&&nativeTargets.has(item.id))return nativeRemoval(item.id,roots,entries,progress);
  const allowed=new Set();
  for(const root of roots) if(await unchangedRoot(root)) allowed.add(path.resolve(root).toLowerCase());
  const prefixes=Array.from(allowed,root=>root+path.sep);
  let removed=0,changed=0,locked=0,freed=0;
  for(const [index,[file,stamp]] of entries.entries()){
    if(index%500===0) progress?.(index,entries.length);
    try{
      const dir=path.dirname(file);
      const lower=file.toLowerCase();
      const within=prefixes.some(prefix=>lower.startsWith(prefix));
      if(!within || (filter && (!allowed.has(dir.toLowerCase()) || !filter.test(path.basename(file)))) ||
         (await fs.realpath(file)).toLowerCase()!==path.resolve(file).toLowerCase()){
        changed++;continue;
      }
      const st=await fs.lstat(file,{bigint:true});
      if(!st.isFile() || st.isSymbolicLink() || st.nlink!==1n || !st.ino || fingerprint(st)!==stamp){
        changed++;continue;
      }
      // Never remove a directory tree. A browser or driver can add another
      // cache file between confirmation and this call.
      await fs.unlink(file);
      freed+=Number(st.size);
      removed++;
    }catch(error){
      if(error.code==='ENOENT' || error.code==='ENOTDIR') changed++;
      else locked++;
    }
  }
  return {ok:removed>0 || !locked,freed,skippedOnly:!removed&&!locked,
    noteKey:locked || changed?'clean.removedSkipped':'clean.removed',
    noteVars:{n:removed,skipped:changed+locked,changed,locked}};
}
module.exports={supported,remember,fingerprint,removeReviewed,has:item=>manifests.has(item)};
