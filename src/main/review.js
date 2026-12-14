'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');

function consistent(previous,current,ids,review,retention,now=Date.now()){
  if (!previous || !review || review.when!==previous.when || now-previous.when>1800000 ||
      retention!==review.retention || !Array.isArray(ids) || !ids.length || new Set(ids).size!==ids.length) return false;
  const identity=i=>JSON.stringify([i.id,i.group,i.risk,i.needsAdmin,i.path,i.paths,i.size,i.files,i.stamp,i.fileSize,i.detailVars]);
  return ids.every(id=>{
    const a=previous.items.find(i=>i.id===id),b=current.items.find(i=>i.id===id);
    return a && b && !a.partial && !b.partial && identity(a)===identity(b);
  });
}
async function recheck(scanner,items){
  const rows=[];
  if (items.some(i=>i.group==='docker')) rows.push(...(await scanner.scanDocker()).items);
  if (items.some(i=>i.group==='vhdx')) rows.push(...await scanner.scanVhdx());
  for (const item of items) {
    const spec=scanner.WIN_TARGETS.find(t=>t.id===item.id);
    if(spec){
      for (const dir of spec.dirs || (spec.dir?[spec.dir]:[])) {
        const resolved=path.resolve(require('./util').expand(dir));
        const real=await fs.realpath(resolved).catch(()=>null);
        if(real && real.toLowerCase()!==resolved.toLowerCase()) return [];
      }
      const fresh=await scanner.measureTarget(spec);
      if(fresh) rows.push(fresh);
    }
  }
  return rows;
}
// An observed volume change is not necessarily attributable to this operation.
async function volumes(paths=[]){
  const roots=[...new Set([process.env.SystemDrive||'C:',...paths.map(p=>path.parse(p).root.slice(0,2))]
    .filter(p=>/^[a-z]:$/i.test(p)).map(p=>p.toUpperCase()))];
  const values={};
  for(const drive of roots){
    try {
      const s=await fs.statfs(drive+path.sep);
      values[drive]={total:s.blocks*s.bsize,free:s.bavail*s.bsize};
    } catch { /* unavailable drives have no delta */ }
  }
  return values;
}
async function changes(before){
  const after=await volumes(Object.keys(before).map(d=>d+path.sep));
  return Object.entries(before).filter(([d,s])=>s.total>0 && s.total===after[d]?.total)
    .map(([drive,s])=>({drive,delta:after[drive].free-s.free}));
}
module.exports={consistent,recheck,volumes,changes};
