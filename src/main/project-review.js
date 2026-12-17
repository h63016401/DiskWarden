'use strict';
const fs=(process.versions.electron?require('original-fs'):require('node:fs')).promises;
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const projectIdentity=require('./project-identity');
const {projectKind,fileStamp}=require('./analyzer');

function deny(reason='changed'){throw Object.assign(new Error(reason),{reason});}
const rootStamp=s=>[s.dev,s.ino,s.mtimeNs].join(':');
const identity=s=>[s.dev,s.ino].join(':');
async function inspect(p,folder){
  const s=await fs.lstat(p,{bigint:true});
  if(!s.ino || s.isSymbolicLink() || (folder?!s.isDirectory():!s.isFile()||s.nlink!==1n)) deny('protected');
  return s;
}
async function direct(p){
  if((await fs.realpath(p)).toLowerCase()!==path.resolve(p).toLowerCase()) deny('protected');
}
async function marker(rec){
  const dir=path.dirname(rec.path), name=path.basename(rec.path);
  if(dir!==rec.project) deny();
  const names=new Set();
  if(name==='target') for(const m of ['Cargo.toml','pom.xml']){
    const p=path.join(dir,m);
    try{await inspect(p,false);names.add(m);}catch(e){if(e.code!=='ENOENT') throw e;}
  }
  if(!rec.kind || projectKind(name,names)!==rec.kind) deny('protected');
}
async function inventory(rec,budget,valid){
  const root=rec.path;
  await direct(root);
  await marker(rec);
  const files=[],dirs=[],members=[];
  let size=0;
  async function walk(dir,depth){
    if(depth>128 || !valid()) deny('stale');
    const st=await inspect(dir,true);
    if(!depth && rootStamp(st)!==rec.stamp) deny();
    const entries=await fs.readdir(dir,{withFileTypes:true});
    if(entries.length>budget.left) deny('limit');
    entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    for(const entry of entries){
      if(--budget.left<0 || Date.now()>budget.deadline) deny('limit');
      if(!valid()) deny('stale');
      if(entry.name.toLowerCase()==='.git'||entry.isSymbolicLink()) deny('protected');
      const p=path.join(dir,entry.name);
      if(entry.isDirectory()) await walk(p,depth+1);
      else {
        const info=await inspect(p,false);
        members.push(projectIdentity.member(p,info));
        size+=Number(info.size);
        files.push([p,fileStamp(info),Number(info.size)]);
      }
    }
    if(fileStamp(await inspect(dir,true))!==fileStamp(st)) deny();
    dirs.push([dir,identity(st),fileStamp(st)]);
  }
  await walk(root,0);
  if(files.length!==rec.files || size!==rec.size || projectIdentity.scope(members)!==rec.scope) deny();
  return {files,dirs,size};
}
const equal=(a,b)=>a.length===b.length&&a.every((row,i)=>row.every((v,j)=>v===b[i][j]));
const reason=e=>e.reason||(['EPERM','EBUSY','EACCES'].includes(e.code)?'locked':'changed');
function createReview({current,protectedPath,now=Date.now,limit=300000}){
  let plan,revision=0;
  function cancel(){revision++;plan=null;}
  const budget=()=>({left:limit,deadline:Date.now()+90000});
  async function prepare(paths){
    cancel();
    const scan=current(),rev=revision;
    if(!scan||!Array.isArray(paths)||!paths.length||paths.length>500||new Set(paths).size!==paths.length)
      return {reason:'scope'};
    const rows=[],skipped=[],cap=budget();
    const valid=()=>current()===scan&&rev===revision;
    for(const p of paths){
      const rec=scan.projects.find(x=>x.path===p);
      if(!rec||rec.protected||protectedPath(p)) return {reason:'protected'};
      try{rows.push({rec,snap:await inventory(rec,cap,valid)});}
      catch(e){skipped.push({path:p,reason:reason(e)});}
    }
    if(!valid()) return {reason:'stale'};
    if(!rows.length) return {reason:skipped[0].reason,skipped};
    const token=randomUUID();
    plan={token,rows,scan,rev,at:now()};
    return {token,items:rows.map(({rec})=>({path:rec.path,size:rec.size,files:rec.files})),skipped};
  }
  async function execute(token){
    const saved=plan;
    plan=null;
    if(!saved||token!==saved.token) return {reason:'stale'};
    const {scan,rev,at}=saved;
    const valid=()=>current()===scan&&rev===revision&&now()>=at&&now()-at<1800000;
    const results=[];
    let freed=0;
    for(const {rec,snap} of saved.rows){
      const p=rec.path;
      let removed=0;
      try{
        if(!valid()||protectedPath(p)) deny('stale');
        const fresh=await inventory(rec,budget(),valid);
        if(!equal(snap.files,fresh.files)||!equal(snap.dirs,fresh.dirs)) deny();
        // Never recursively remove the tree. A new child prevents rmdir.
        for(const [file,stamp,bytes] of snap.files){
          if(!valid()) deny('stale');
          await direct(file);
          if(fileStamp(await inspect(file,false))!==stamp) deny();
          await fs.unlink(file);
          freed+=bytes;removed++;
        }
        for(const [dir,id] of snap.dirs){
          if(!valid()) deny('stale');
          await direct(dir);
          if(identity(await inspect(dir,true))!==id) deny();
          await fs.rmdir(dir);
        }
        results.push({path:p,ok:true,removed});
      }catch(e){results.push({path:p,ok:false,reason:reason(e),removed});}
    }
    return {ok:results.every(r=>r.ok),results,freed};
  }
  return {prepare,execute,cancel};
}
module.exports={createReview};
