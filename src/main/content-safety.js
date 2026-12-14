'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {run}=require('./util');

// Query metadata in batches before opening candidate streams. A missing or
// inaccessible attribute set is never an invitation to hydrate a cloud file.
async function readable(paths,probe=run,flags=null,cancel=null){
  const unique=[...new Set(paths)],allowed=new Set();
  if (process.platform!=='win32' && probe===run) return new Set(unique);
  const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const script=`$ErrorActionPreference='Stop'
    $p=$env:DW_CHECK_ITEMS | ConvertFrom-Json
    $i=0
    foreach($entry in $p) {
      try {
        $flags=[int][IO.File]::GetAttributes($entry)
        [Console]::WriteLine([string]$i+','+[string]$flags)
      } catch {}
      $i++
    }`;
  let batch=[],length=0;
  async function flush(){
    if(cancel?.paused) await cancel.ready();
    if (!batch.length || cancel?.cancelled) {batch=[];length=0;return;}
    const result=await probe(ps,['-NoProfile','-NonInteractive','-Command',script],
      {timeout:18000,env:{...process.env,DW_CHECK_ITEMS:JSON.stringify(batch)}});
    if(!result.failed) for(const line of result.stdout.split(/\s+/)){
      const match=/^(\d+)(?:,(\d+))?$/.exec(line);
      const p=match && batch[Number(match[1])];
      if(p){
        const mask=Number(match[2]||0);
        flags?.set(p,mask);
        if(!(mask & 0x441010)) allowed.add(p);
      }
    }
    batch=[];length=0;
  }
  for(const p of unique){
    const size=JSON.stringify(p).length+1;
    if(size>24000) continue;
    if(length+size>24000) await flush();
    length+=size;batch.push(p);
  }
  await flush();
  return allowed;
}
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.nlink].join(':');
async function verifyFile(p,hash){
  const st=await fs.promises.lstat(p,{bigint:true});
  if (!st.isFile() || st.isSymbolicLink() || st.nlink!==1n ||
      (await fs.promises.realpath(p)).toLowerCase()!==path.resolve(p).toLowerCase()) return false;
  const digest=createHash('sha256');
  for await(const buf of fs.createReadStream(p)) digest.update(buf);
  return digest.digest('hex')===hash && stamp(await fs.promises.lstat(p,{bigint:true}))===stamp(st);
}

// The large-files tab and duplicate tab share selections. Treat the whole
// pending batch as gone before checking that an independent copy will remain.
async function guardCopies(groups,selected,check=verifyFile,inspect=readable){
  const chosen=new Set(selected),blocked=new Set();
  const affected=groups.filter(g=>g.paths.some(p=>chosen.has(p)));
  const local=await inspect(affected.flatMap(g=>g.paths));
  for(const g of affected){
    const targets=g.paths.filter(p=>chosen.has(p));
    const matches=async p=>local.has(p) && await check(p,g.hash).catch(()=>false);
    let retained=false;
    for (const p of g.paths) if (!chosen.has(p) && await matches(p)){retained=true;break;}
    for (const p of targets) if (!retained || !await matches(p)) blocked.add(p);
  }
  return blocked;
}
module.exports={readable,guardCopies};
