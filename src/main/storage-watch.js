'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {run} = require('./util');
const native=require('./native');
const DAY=86400000;
const valid=n=>Number.isSafeInteger(n) && n>=0;
const local=p=>typeof p==='string' && /^[a-z]:\\[^\\]/i.test(p) && !/[?*]/.test(p);
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();

function forecast(history, now=Date.now()) {
  const last=history.findLast(p=>p?.letter && valid(p.total) && p.total);
  const days=new Map();
  if (!last || !valid(last.free) || !valid(last.total) || !last.total || last.free>last.total ||
      !valid(last.at) || last.at<now-2*DAY || last.at>now) return null;
  for (const point of history.slice().reverse()) {
    // Older weekly tasks recorded an event with no drive identity.
    if (!point || !point.letter || !valid(point.total) || !point.total) continue;
    if (point.letter!==last.letter || point.total!==last.total || point.at<now-30*DAY) break;
    if (!valid(point.at) || !valid(point.free) || point.free>point.total || point.at>last.at) continue;
    const day=Math.floor(point.at/DAY);
    if (!days.has(day)) days.set(day,point);
  }
  if (days.size<4) return null;
  // Median daily change across pairs is less sensitive to a single large cleanup.
  const rates=[];
  for (const a of days.values()) for (const b of days.values()) {
    if (b.at-a.at>=DAY) rates.push((a.free-b.free)*DAY/(b.at-a.at));
  }
  rates.sort((a,b)=>a-b);
  const rate=Math.round((rates[Math.floor(rates.length/2)]+rates[Math.floor((rates.length-1)/2)])/2);
  return {rate,samples:days.size,days:last.free===0?0:rate>0?Math.ceil(last.free/rate):null};
}

async function sample(roots,split=false,limit=120000){
  if(!roots.length) return [];
  if(!roots.every(local)) return null;
  const rows=await native.once('sample',{roots,split,limit},35000);
  if(!Array.isArray(rows)||rows.length!==roots.length || !rows.every((s,i)=>s?.path===roots[i] &&
    [s.local,s.online,s.pinned,s.size,s.files].every(valid) && s.local+s.online+s.pinned===s.size &&
    typeof s.partial==='boolean' && Array.isArray(s.children) &&
    s.children.every(c=>typeof c.name==='string' && valid(c.local)))) return null;
  return rows;
}
async function measure(roots,split=false) {
  if (!roots.length) return [];
  if (!roots.every(local)) throw Error('local folders only');
  const rows=await sample(roots,split);
  if(rows){
    if(split) for(const row of rows) row.children.sort((a,b)=>b.local-a.local);
    return rows;
  }
  const script=fs.readFileSync(path.join(__dirname,'storage-metadata.ps1'),'utf8');
  const r=await run(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],
    {timeout:45000,env:{...process.env,DW_STORAGE_ROOTS:JSON.stringify(roots),DW_SPLIT_ROOTS:split?'1':'0'}});
  if (r.failed) throw Error('metadata unavailable');
  const result=JSON.parse(r.stdout);
  if (!Array.isArray(result) || result.length!==roots.length ||
      result.some((s,i)=>s.path!==roots[i] || ![s.local,s.online,s.pinned,s.size,s.files].every(valid) ||
        s.local+s.online+s.pinned!==s.size)) throw Error('invalid sample');
  if(split) for(const folder of result) folder.children.sort((a,b)=>b.local-a.local);
  return result;
}
function createTracker({file,now=Date.now,scan=measure}) {
  let folders=[];
  if (fs.existsSync(file)) {
    try {
      folders=JSON.parse(fs.readFileSync(file,'utf8')).filter(f=>local(f?.path)&&Array.isArray(f.samples)).slice(0,8);
    } catch { folders=[]; }
  }
  const save=()=>{
    const data=folders.map(({path,samples})=>({path,samples}));
    fs.writeFileSync(file+'.tmp',JSON.stringify(data));
    fs.renameSync(file+'.tmp',file);
  };
  const report=()=>folders.map(({path,samples,partial})=>{
    const latest=samples.at(-1);
    const baseline=samples.findLast(v=>v.at<=latest.at-7*DAY) || samples[0];
    return {path,partial,at:latest?.at,size:latest?.size,
      delta:!partial && samples.length>1 ? latest.size-baseline.size : null, since:baseline?.at};
  });
  let pending;
  async function refresh(){
    if (pending) return pending;
    if (!folders.length) return [];
    const current=folders.slice();
    pending=(async()=>{
      const data=await scan(current.map(f=>f.path)).catch(()=>[]);
      const at=now();
      current.forEach((f,i)=>{
        const row=data[i];
        f.partial=!row || !!row.partial;
        if (f.partial) return;
        const entries=f.samples.filter(v=>valid(v.size)&&valid(v.at)&&v.at>=at-30*DAY && v.at<=at);
        if (entries.length>1 && at-entries.at(-1).at<3600000 && at-entries.at(-2).at<3600000) entries.pop();
        entries.push({at,size:row.size});
        f.samples=entries.slice(-1500);
      });
      save();
      return report();
    })().finally(()=>{pending=null;});
    return pending;
  }
  async function edit(dir,remove=false) {
    if (!local(dir)) throw Error('folder');
    if (pending) await pending;
    if (remove) folders=folders.filter(f=>!same(f.path,dir));
    else if (!folders.some(f=>same(f.path,dir))) {
      if (folders.length>=8) throw Error('limit');
      folders.push({path:dir,samples:[]});
    }
    save();
    return remove?report():refresh();
  }
  return {refresh,report,edit};
}
function cloudRoots(env) {
  const result=[];
  for(const p of [env.OneDrive,env.OneDriveConsumer,env.OneDriveCommercial]) {
    if(local(p) && !result.some(r=>same(r,p))) result.push(p);
  }
  return result;
}
module.exports={sample,forecast,measure,createTracker,cloudRoots};
