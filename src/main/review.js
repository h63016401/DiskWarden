'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const native=require('./native');
const {createHash}=require('node:crypto');
const consumed=new WeakSet();
const {expand}=require('./util');
const scannedFiles=require('./scanned-files');
const deepBudget={maxEntries:300000,timeBudgetMs:90000};

function invalidReason(previous,ids,proof,retention,now=Date.now()){
  if(consumed.has(previous)||previous?.summaryOnly) return 'replaced';
  if(!previous || !proof || !Number.isFinite(previous.when) || proof.when!==previous.when ||
      (proof.revision??0)!==(previous.revision??0)) return 'replaced';
  if(now<previous.when || now-previous.when>1800000) return 'expired';
  if(!Array.isArray(ids)||!ids.length||ids.length>previous.items.length||new Set(ids).size!==ids.length) return 'scope';
  if(ids.includes('docker.buildcache') && proof.retention!==retention) return 'policy';
  return null;
}
const identity=i=>JSON.stringify([i.id,i.group,i.risk,i.needsAdmin,i.path,i.paths,i.size,i.files,i.stamp,i.fileSize,i.detailVars]);
const signature=item=>createHash('sha256').update(identity(item)).digest('hex');
function same(a,b){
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
async function validate({previous,ids,proof,compact,retention,scanner,filter,reason,preview=native.once}){
  const invalid=invalidReason(previous,ids,proof,retention);
  if(invalid) return {stale:true,reason:invalid};
  const picked=previous.items.filter(i=>ids.includes(i.id));
  if(picked.length!==ids.length || picked.some(i=>(i.group==='vhdx')!==compact)) return {stale:true,reason:'scope'};
  const allowed=filter({items:picked}).items;
  const fresh=filter({items:await recheck(scanner,allowed.filter(i=>!i.partial))}).items;
  const interrupted=reason() || invalidReason(previous,ids,proof,retention);
  if(interrupted) return {stale:true,reason:interrupted};
  const chosen=[],skipped=[],evidence=[];
  for(const item of picked){
    const current=fresh.find(i=>i.id===item.id);
    evidence.push({index:previous.items.indexOf(item),partial:!!(item.partial||current?.partial),disk:item.group==='vhdx',
      expected:signature(item),actual:current?signature(current):null,allowed:allowed.includes(item)});
    if(consistent(previous,{items:fresh},[item.id],proof,retention)) chosen.push(item);
    else skipped.push({id:item.id,reason:item.partial||current?.partial?'partial':
      !allowed.includes(item)?'protected':current?'changed':'unavailable'});
  }
  // The helper only sees anonymous indices and fingerprints. It can veto a
  // decision but cannot add a target or dispatch a second cleanup.
  const result=await preview('review',{plan:{rows:evidence,when:previous.when,proofTime:proof.when,now:Date.now(),
    revision:previous.revision??0,proofRevision:proof.revision??0,summaryOnly:!!previous.summaryOnly,compact,
    policyMatches:!ids.includes('docker.buildcache')||proof.retention===retention}});
  const late=reason()||invalidReason(previous,ids,proof,retention);
  if(late)return {stale:true,reason:late};
  if(result===undefined && require('node:fs').existsSync(native.exe))return {stale:true,reason:'disagreement'};
  if(result!==undefined){
    const decisions=picked.map(item=>skipped.find(row=>row.id===item.id)?.reason||'allow');
    if(!Array.isArray(result?.rows)||result.rows.length!==decisions.length||decisions.some((value,i)=>result.rows[i]!==value))
      return {stale:true,reason:'disagreement'};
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
function consume(scan){
  if(!scan||scan.summaryOnly||consumed.has(scan))return false;
  consumed.add(scan);
  return true;
}
module.exports={consume,consistent,recheck,volumes,changes,validate,measureDeep,invalidReason};
