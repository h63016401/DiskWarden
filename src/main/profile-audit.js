'use strict';
// No input paths from the renderer. The beta can check an old profile on
// demand, but never takes ownership of the live quarantine or its scheduler.
const fs=(process.versions.electron?require('original-fs'):require('node:fs')).promises;
const path=require('node:path');
const {createHash}=require('node:crypto');
const collection=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const number=v=>Number.isSafeInteger(v)&&v>=0;
const validators={
  'settings.json':v=>collection(v)&&(!v.recentRoots||Array.isArray(v.recentRoots))&&(!v.ai||collection(v.ai)),
  'history.json':v=>Array.isArray(v)&&v.every(p=>number(p.at)&&number(p.free)),
  'cleans.json':v=>Array.isArray(v)&&v.every(p=>number(p.at)),
  'folders.json':v=>Array.isArray(v)&&v.every(f=>typeof f.path==='string'&&Array.isArray(f.samples)),
  'growth.json':v=>collection(v)&&Object.entries(v).every(([k,rows])=>k==='sent'?collection(rows):Array.isArray(rows)),
};
const snapshotName=/^[a-f0-9]{64}\.json$/;
async function regular(p,folder=false){
  const st=await fs.lstat(p,{bigint:true});
  if(st.isSymbolicLink() || (folder?!st.isDirectory():!st.isFile()||st.nlink!==1n||st.size>33554432n)||
    (await fs.realpath(p)).toLowerCase()!==path.resolve(p).toLowerCase())throw Error('unsafe');
  return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(':');
}
async function exists(p){
  try{await fs.lstat(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
}
async function read(p){
  const before=await regular(p),bytes=await fs.readFile(p);
  if(before!==await regular(p))throw Error('changed');
  return bytes;
}
const digest=data=>createHash('sha256').update(data).digest('hex');
async function inspectProfile(root,vault,decrypt){
  const counts={files:0,snapshots:0,held:0,registration:0,errors:0};
  const entries=[];
  if(await exists(root)){
    await regular(root,true);
    const names=Object.keys(validators);
    const snapshots=path.join(root,'snapshots');
    if(await exists(snapshots)){
      await regular(snapshots,true);
      const namesOnDisk=(await fs.readdir(snapshots)).filter(name=>snapshotName.test(name));
      if(namesOnDisk.length>500)throw Error('limit');
      names.push(...namesOnDisk.map(name=>path.join('snapshots',name)));
    }
    for(const name of names){
      const p=path.join(root,name);
      if(!await exists(p))continue;
      try{
        const bytes=await read(p),data=JSON.parse(bytes);
        if(validators[name]){
          if(!validators[name](data))throw Error('format');
        }else{
          if(!Array.isArray(data)||data.length>12)throw Error('format');
          for(const item of data){
            if(!item.id||!number(item.at)||!number(item.root?.size)||typeof item.root?.path!=='string'||
                !Array.isArray(item.root.children)||!item.volume)throw Error('snapshot');
            const key=digest(JSON.stringify([item.volume,item.root.path.toLowerCase()]));
            if(path.basename(name)!==key+'.json')throw Error('volume');
          }
          counts.snapshots+=data.length;
        }
        entries.push({name,sha:digest(bytes)});
        counts.files++;
      }catch{counts.errors++;}
    }
  }
  const index=path.join(vault,'index.dat');
  if(await exists(index)){
    await regular(vault,true);
    try{
      const encrypted=await read(index);
      const data=JSON.parse(decrypt(encrypted));
      if(!Array.isArray(data.records)||!Array.isArray(data.known))throw Error('index');
      for(const r of data.records){
        if(!['held','registration','restored','binned'].includes(r.status))throw Error('state');
        if(r.status==='held')counts.held++;
        if(r.status==='registration')counts.registration++;
      }
    }catch{counts.errors++;}
  }
  return {counts,entries};
}
async function audit(root,vault,decrypt){
  try{
    const {counts}=await inspectProfile(root,vault,decrypt);
    const status=counts.errors?'blocked':counts.held||counts.registration?'restore':counts.files?'checked':'empty';
    return {status,...counts};
  }catch{return {status:'blocked',errors:1};}
}

// Only the migration rehearsal uses this routine. There is no overwrite
// branch. Stage beside an unused destination and publish in one rename.
async function rehearse(root,vault,decrypt,destination){
  const parent=path.dirname(destination);
  await regular(parent,true);
  if(path.resolve(root)===path.resolve(destination)||await exists(destination)) throw Error('destination');
  const {entries,counts}=await inspectProfile(root,vault,decrypt);
  if(counts.errors||!counts.files||counts.held||counts.registration) throw Error('not ready');
  const stage=await fs.mkdtemp(path.join(parent,'dw-stage-'));
  for(const {name,sha} of entries){
    const bytes=await read(path.join(root,name));
    if(digest(bytes)!==sha)throw Error('changed');
    const p=path.join(stage,name);
    await fs.mkdir(path.dirname(p),{recursive:true});
    await fs.writeFile(p,bytes,{flag:'wx',flush:true,mode:0o600});
    if(digest(await read(p))!==sha)throw Error('copy');
  }
  const last=await inspectProfile(root,vault,decrypt);
  if(JSON.stringify(last.entries)!==JSON.stringify(entries)||last.counts.errors||last.counts.held||last.counts.registration)throw Error('changed');
  if(await exists(destination))throw Error('destination');
  await fs.rename(stage,destination);
  return counts;
}
module.exports={audit,rehearse};
