'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {expand}=require('./util');
const scannedFiles=require('./scanned-files');
const deepBudget={maxEntries:300000,timeBudgetMs:90000};

function invalidReason(previous,ids,proof,retention,now=Date.now()){
  if(previous?.summaryOnly) return 'replaced';
  if(!previous || !proof || !Number.isFinite(previous.when) || proof.when!==previous.when ||
      (proof.revision??0)!==(previous.revision??0)) return 'replaced';
  if(now<previous.when || now-previous.when>1800000) return 'expired';
  if(!Array.isArray(ids)||!ids.length||ids.length>previous.items.length||new Set(ids).size!==ids.length) return 'scope';
  if(ids.includes('docker.buildcache') && proof.retention!==retention) return 'policy';
  return null;
}
function same(a,b){
  const identity=i=>JSON.stringify([i.id,i.group,i.risk,i.needsAdmin,i.path,i.paths,i.size,i.files,i.stamp,i.fileSize,i.detailVars]);
  return !!a && !!b && !a.partial && !b.partial && identity(a)===identity(b);
}
function consistent(previous,current,ids,proof,retention,now=Date.now()){
  return !invalidReason(previous,ids,proof,retention,now) &&
    ids.every(id=>same(previous.items.find(i=>i.id===id),current.items.find(i=>i.id===id)));
}
async function direct(spec){
  for(const dir of spec.dirs || (spec.dir?[spec.dir]:[])){
    const resolved=path.resolve(expand(dir));
    try{
      const info=await fs.lstat(resolved);
      if(!info.isDirectory() || info.isSymbolicLink() ||
         (await fs.realpath(resolved)).toLowerCase()!==resolved.toLowerCase()) return false;
    }catch(error){if(error.code!=='ENOENT') return false;}
  }
  return true;
}
async function measureDeep(scanner,id){
  const target=scanner.WIN_TARGETS.find(t=>t.id===id);
  if(!target || target.special || !await direct(target)) return null;
  const item=await scanner.measureTarget(target,deepBudget);
  if(item) item.deep=true;
  return item;
}
async function recheck(scanner,items){
  const rows=[];
  if (items.some(i=>i.group==='docker')) rows.push(...(await scanner.scanDocker()).items);
  if (items.some(i=>i.group==='vhdx')) rows.push(...await scanner.scanVhdx());
  for (const item of items) {
    const spec=scanner.WIN_TARGETS.find(t=>t.id===item.id);
    if(!spec || !await direct(spec)) continue;
    // A changing cache is normal. Every member of a private file manifest is
    // checked immediately before unlink. Other targets still require a full match.
    if(scannedFiles.supported(spec)){
      if(scannedFiles.has(item)) rows.push(item);
      continue;
    }
    const fresh=await scanner.measureTarget(spec,item.deep?deepBudget:undefined);
    if(fresh) rows.push(fresh);
  }
  return rows;
}
async function validate({previous,ids,proof,compact,retention,scanner,filter,reason}){
  const invalid=invalidReason(previous,ids,proof,retention);
  if(invalid) return {stale:true,reason:invalid};
  const picked=previous.items.filter(i=>ids.includes(i.id));
  if(picked.length!==ids.length || picked.some(i=>(i.group==='vhdx')!==compact)) return {stale:true,reason:'scope'};
  const allowed=filter({items:picked}).items;
  const fresh=filter({items:await recheck(scanner,allowed.filter(i=>!i.partial))}).items;
  const interrupted=reason() || invalidReason(previous,ids,proof,retention);
  if(interrupted) return {stale:true,reason:interrupted};
  const chosen=[],skipped=[];
  for(const item of picked){
    const current=fresh.find(i=>i.id===item.id);
    if(consistent(previous,{items:fresh},[item.id],proof,retention)) chosen.push(item);
    else skipped.push({id:item.id,reason:item.partial||current?.partial?'partial':
      !allowed.includes(item)?'protected':current?'changed':'unavailable'});
  }
  if(!chosen.length || (compact && skipped.length)) return {stale:true,reason:skipped[0]?.reason||'scope',skipped};
  return {chosen,skipped};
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
module.exports={consistent,recheck,volumes,changes,validate,measureDeep,invalidReason};
