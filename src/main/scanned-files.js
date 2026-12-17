'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');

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

async function removeReviewed(item,roots,filter,progress){
  const entries=manifests.get(item);
  if(!entries || item.partial || !entries.length) return {ok:false,freed:0,noteKey:'review.stale'};
  manifests.delete(item);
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
