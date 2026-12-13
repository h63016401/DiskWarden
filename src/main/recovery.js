'use strict';
const path = require('node:path');
const fs = (process.versions.electron ? require('original-fs') : require('node:fs')).promises;
const { randomUUID } = require('node:crypto');

const day=86400000;
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

async function exists(p) {
  try { await fs.lstat(p); return true; }
  catch (e) { if (e.code==='ENOENT') return false; throw e; }
}

// The private index is written before a same-volume rename. A new user
// session can recover a moved folder even if the app stopped before forget().
// No restore target, registry command or source path comes from the renderer.
function recovery(io,{physical,snapshot,allowed}) {
  const root=io.vault, now=io.now || Date.now;
  const file=path.join(root,'index.dat');
  async function load() {
    if (!await exists(root)) {
      await physical(path.dirname(root));
      await fs.mkdir(root);
    }
    await physical(root);
    if (!await exists(file)) return {days:14,records:[],known:[]};
    await physical(file,true);
    const data=JSON.parse(io.open(await fs.readFile(file)));
    if (!Array.isArray(data.records) || !Array.isArray(data.known)) throw Error('Invalid recovery index');
    return data;
  }
  async function save(data) {
    const pending=path.join(root,randomUUID()+'.new');
    await physical(root);
    await fs.writeFile(pending,io.seal(JSON.stringify(data)),{flag:'wx',mode:0o600,flush:true});
    await fs.rename(pending,file);
  }
  async function inventory(items) {
    const data=await load();
    const seen=new Map(data.known.map(item=>[item.folder.toLowerCase(),item]));
    for (const {name,folder,publisher,dir,dedicated} of items) {
      if (folder) seen.set(folder.toLowerCase(),{name,folder,publisher,dir:dedicated?dir:null,dedicated});
    }
    data.known=[...seen.values()].slice(-3000);
    await save(data);
    return data.known;
  }
  const location=r=>path.join(root,r.id,path.basename(r.dir));
  async function hold({dir,name,kind,snap,entry}) {
    const data=await load();
    const values=entry ? await io.backup(entry) : undefined;
    if (entry && (!Array.isArray(values) || !values.length)) throw Error('No backup');
    const id=randomUUID(),at=now();
    const rec={id,dir,name,kind,at,status:'held',size:snap.size,files:snap.files,stamp:snap.stamp,entry,values};
    const slot=path.join(root,id);
    await fs.mkdir(slot);
    await physical(slot);
    data.records.unshift(rec);
    await save(data);
    try {
      if ((await snapshot(dir)).stamp!==snap.stamp || io.protection()(dir,true)) throw Error('Changed');
      await fs.rename(dir,location(rec));
    } catch(e) {
      data.records.shift();
      await save(data);
      await fs.rmdir(slot).catch(()=>{});
      throw e;
    }
    return values;
  }
  async function report(days) {
    const data=await load();
    if (days!==undefined) {
      if (![7,14,30].includes(days)) return {error:'stale'};
      data.days=days;
      await save(data);
    }
    const records=[];
    for (const {id,dir,name,kind,at,size,files,status,entry,changed} of data.records) {
      const due=at+data.days*day;
      const missing=status==='held' && !await exists(location({id,dir}));
      records.push({id,dir,name,kind,at,size,files,changed,registration:!!entry,
        status:missing?'missing':status,due,expired:status==='held' && now()>=due});
    }
    return {records,days:data.days};
  }

  async function finish(id,operation) {
    if (typeof id!=='string' || !uuid.test(id) || !['restore','bin'].includes(operation)) return {error:'stale'};
    const data=await load();
    const r=data.records.find(item=>item.id===id);
    if (!r || !['held','registration'].includes(r.status)) return {error:'stale'};
    const source=location(r),retry=r.status==='registration';
    if (retry && operation!=='restore') return {error:'stale'};
    let snap;
    try { snap=await snapshot(retry?r.dir:source); } catch { return {error:'conflict'}; }
    if (snap.stamp!==r.stamp || io.protection()(r.dir,true)) return {error:'conflict'};
    if (operation==='bin') {
      await io.trash(source);
      r.status='binned';
    } else {
      const rows=await io.read();
      if (!allowed(r,rows) || !retry && await exists(r.dir)) return {error:'conflict'};
      await physical(path.dirname(r.dir));
      if (!retry) await fs.rename(source,r.dir);
      r.status='restored';
      if (r.entry && !rows.some(row=>row.scope==='user' && row.key.toLowerCase()===r.entry.key.toLowerCase())) {
        try { await io.restore(r.entry,r.dir,r.values); }
        catch { r.status='registration'; }
      }
    }
    r.changed=now();
    if (r.status!=='registration') { delete r.values; delete r.entry; }
    await save(data);
    await fs.rmdir(path.dirname(source)).catch(()=>{});
    return {...await report(),notice:r.status};
  }
  return {inventory,hold,report,finish};
}
module.exports={recovery};
