'use strict';
const native=require('./native');
const fs = require('node:fs/promises');
const path = require('node:path');

// Only join references to files independently measured in this scan. A manifest
// or a snapshot link must never direct the scanner to open an arbitrary target.
function createIndex(tool, root) {
  const manifests=[];
  const blobs = new Map(), versions = new Map();
  const windows = process.platform === 'win32';
  const norm = p => windows ? p.toLowerCase() : p;
  const hf = /^((?:models|datasets)--[^/]+)\/snapshots\/([^/]+)\/.+/;
  const rel = p => path.relative(root,p).split(path.sep).join('/');
  function version(name) {
    if (!versions.has(name)) versions.set(name,{ name, refs:new Set(), incomplete:false });
    return versions.get(name);
  }
  async function link(p) {
    if (tool !== 'Hugging Face') return;
    const match = hf.exec(rel(p));
    if (!match) return;
    const v = version(match[1]+'/'+match[2]);
    try {
      const to = rel(path.resolve(path.dirname(p),await fs.readlink(p)));
      if (to.startsWith(match[1]+'/blobs/') && !to.slice(match[1].length+7).includes('/')) v.refs.add(norm(to));
      else v.incomplete = true;
    } catch { v.incomplete = true; }
  }
  async function file(p,id,size,nlink=1) {
    const key = rel(p);
    if (tool === 'Hugging Face') {
      const match = hf.exec(key);
      if (match) version(match[1]+'/'+match[2]).refs.add(norm(key));
      else if (!/^[^/]+\/blobs\/[^/]+$/.test(key)) return;
    } else if (tool === 'Ollama') {
      if (key.startsWith('manifests/')) {
        const parts = key.split('/');
        const v = version(parts.slice(1,-1).join('/')+':'+parts.at(-1));
        if (size > 524288) { v.incomplete=true; return; }
        manifests.push({p,v,id,size});
        return;
      }
      if (!key.startsWith('blobs/')) return;
    } else return;
    blobs.set(norm(key),{id,size,nlink,name:key});
  }
  async function results() {
    const readable=await require('./content-safety').readable(manifests.map(m=>m.p));
    for (const {p,v,id,size} of manifests) {
      try {
        if(!readable.has(p)) throw Error('unavailable');
        const st=await fs.lstat(p,{bigint:true});
        if (!st.isFile() || st.dev+':'+st.ino!==id || Number(st.size)!==size) throw Error('changed');
        const manifest=JSON.parse(await fs.readFile(p,'utf8'));
        if(!Array.isArray(manifest.layers)) throw Error('unknown');
        for (const layer of [manifest.config,...manifest.layers]) {
          const digest=layer?.digest;
          if(typeof digest==='string' && /^sha256:[a-f0-9]{64}$/i.test(digest))
            v.refs.add('blobs/'+digest.toLowerCase().replace(':','-'));
          else v.incomplete=true;
        }
      } catch { v.incomplete=true; }
    }
    const counts = new Map();
    for (const v of versions.values()) {
      v.files = new Map();
      for (const ref of v.refs) {
        const b = blobs.get(ref);
        if (!b) v.incomplete=true;
        else v.files.set(b.id,b.size);
      }
    }
    const rowsById=[...versions.values()];
    let summary=versions.size && rowsById.reduce((n,v)=>n+v.files.size,0)<=50000
      ? await native.once('weights',{versions:rowsById.map(v=>[...v.files])}):null;
    const valid=n=>Number.isSafeInteger(n) && n>=0;
    if(!Array.isArray(summary?.rows)||summary.rows.length!==versions.size||!valid(summary.shared)||
      !summary.rows.every(pair=>Array.isArray(pair)&&pair.length===2&&pair.every(valid)&&pair[0]>=pair[1])) summary=null;
    if(!summary) for(const v of versions.values()) for(const id of v.files.keys()) counts.set(id,(counts.get(id)||0)+1);
    const shared = new Map();
    const rows = rowsById.map((v,i)=>{
      if(summary){
        const [total,common]=summary.rows[i];
        return {name:v.name,total,common,incomplete:v.incomplete};
      }
      let total=0, common=0;
      for (const [id,size] of v.files) {
        total+=size;
        if (counts.get(id)>1) { common+=size; shared.set(id,size); }
      }
      return {name:v.name,total,common,incomplete:v.incomplete};
    }).sort((a,b)=>b.total-a.total || a.name.localeCompare(b.name));
    // Index ALL versions before limiting the renderer list. Each physical
    // identity contributes at most once to a given set of owners.
    const physical=new Map(), groups=new Map();
    let uncertain=rows.some(v=>v.incomplete);
    for(const b of blobs.values()){
      if(!physical.has(b.id)) physical.set(b.id,{...b,links:0,owners:[]});
      const file=physical.get(b.id);
      file.links++;
      if(file.nlink!==b.nlink || file.size!==b.size) uncertain=true;
    }
    rows.forEach((row,i)=>{
      for(const id of versions.get(row.name).files.keys()) physical.get(id).owners.push(i);
    });
    let examples=0;
    for(const b of physical.values()){
      if(!b.owners.length || b.owners[0]>=100) continue;
      if(b.nlink!==b.links || /:0$/.test(b.id)) uncertain=true;
      const key=b.owners.join(',');
      if(!groups.has(key)) groups.set(key,{owners:b.owners.filter(i=>i<100),hidden:b.owners.filter(i=>i>=100).length,
        extra:b.owners.slice(0,103).filter(i=>i>=100).slice(0,3).map(i=>rows[i].name),size:0,files:0,samples:[]});
      const group=groups.get(key);
      group.size+=b.size;
      group.files++;
      if(b.owners.length>1 && group.samples.length<3 && examples<128) {
        group.samples.push(b.name); examples++;
      }
    }
    return { versions:rows.slice(0,100), versionCount:rows.length,
      usage:rows.length?{groups:[...groups.values()],uncertain}:null,
      sharedBytes:summary?.shared??[...shared.values()].reduce((a,b)=>a+b,0) };
  }
  return {link,file,results};
}
module.exports={createIndex};
