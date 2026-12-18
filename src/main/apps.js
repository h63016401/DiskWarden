'use strict';
const path = require('node:path');
const fs = (process.versions.electron ? require('original-fs') : require('node:fs')).promises;
const { createHash, randomUUID } = require('node:crypto');
const native=require('./native');
const { recovery } = require('./recovery');
const { iconsFor } = require('./app-icons');

const guid = /^\{[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\}$/i;
const restricted = /diskwarden|hotfix|redistributable|webview2 runtime|windows (?:sdk|driver|update)|\.net (?:core|runtime)|security update/i;
const reserved = /^(?:appdata|common files|application data|microsoft|microsoft shared|packages|programs?|program files(?: \(x86\))?|windows(?:apps)?|system(?:32)?|temp|users|public|documents|pictures|local|roaming|desktop|downloads|default|cache|data|config|shared|vendor|resources|logs|tools|apps|software|update|installer|start menu|history|fonts|application|node_modules|diskwarden)$/i;
const component = s => typeof s === 'string' && s.length >= 3 && s.length <= 100 &&
  !reserved.test(s) && !/^[.\s]|[. ]$|[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s);
const norm = p => path.resolve(p).toLowerCase();
const same = (a,b) => norm(a) === norm(b);
const inside = (p,dir) => same(p,dir) || norm(p).startsWith(norm(dir)+path.sep);
const overlaps = (a,b) => inside(a,b) || inside(b,a);
const identity = a => a.scope + '\\' + a.key.toLowerCase();
const visible = a => !!a.name && !a.hidden && !restricted.test(a.name) && !!a.command;

function absolute(value) {
  const s = value?.trim().replace(/^"([^"]+)"$/, '$1');
  if (!s || !path.isAbsolute(s) || /^[\\/]{2}|(?:^|[\\/])\.{1,2}(?:[\\/]|$)|["\x00-\x1f]/.test(s) ||
      (process.platform==='win32' && !/^[a-z]:\\[^:]+$/i.test(s))) return null;
  return path.resolve(s);
}

function registeredExe(a) {
  const match = /^(?:"([^"]+\.exe)"|([^"\s]+\.exe))(?:\s+(.+))?$/i.exec(a.command.trim());
  const exe = match && absolute(match[1] || match[2]);
  return {exe,arg:match?.[3]};
}

function executable(a) {
  const {exe,arg}=registeredExe(a);
  if (!exe || !/^(?:unins\d*|uninstall(?: [^\\/]*)?|update)\.exe$/i.test(path.basename(exe))) return null;
  const update = /^update\.exe$/i.test(path.basename(exe));
  if (update ? arg!=='--uninstall' : arg && !(a.scope==='user' && /^\/currentuser$/i.test(arg))) return null;
  return { exe, args:arg ? [arg] : [] };
}

function describe(a, io) {
  const msi = a.msi && guid.test(a.key);
  const command = executable(a);
  const dir = a.location ? absolute(a.location) : (command && path.dirname(command.exe));
  const version = a.version && a.name.endsWith(' '+a.version) ? a.version.length+1 : 0;
  const folder = version ? a.name.slice(0,-version) : a.name;
  const dedicated = dir && component(folder) && path.basename(dir).toLowerCase() === folder.toLowerCase()
    && io.programs.some(root => same(root,path.dirname(dir)));
  const direct = !a.msi && command && dir && same(dir,path.dirname(command.exe)) &&
    component(path.basename(dir)) && io.programs.some(root => inside(dir,root) && !same(dir,root));
  const force = !!(dedicated && direct && a.scope==='user' && !a.hasChildren &&
    same(io.user,path.dirname(dir)) && !/[\\/\x00-\x1f]/.test(a.key) &&
    !/driver|runtime|service|antivirus|security|firewall|defender/i.test(a.name));
  return { name:a.name, folder, publisher:a.publisher, version:a.version, size:a.size, scope:a.scope,
    dir, dedicated:!!dedicated, iconDir:!!dir && io.programs.some(p=>inside(dir,p) && !same(dir,p)),
    force, method:msi?'msi':direct?'exe':'settings' };
}

// Verify every parent. A junction above the target is as significant as a
// junction inside it. Do not let Electron treat a real .asar file as a directory.
async function physical(p, file=false) {
  const s = await fs.lstat(p);
  if (s.isSymbolicLink() || !(file ? s.isFile() : s.isDirectory()) || !same(await fs.realpath(p),p)) throw Error('unsafe');
  for (let d=path.dirname(p); d!==path.dirname(d); d=path.dirname(d)) {
    if ((await fs.lstat(d)).isSymbolicLink()) throw Error('unsafe');
  }
}

// Bind consent to a complete sorted inventory rather than just a path or an
// estimated size. Incomplete, changing or excessively large trees are locked.
async function snapshot(root, sample) {
  let files=0, size=0, visited=0, binary=false;
  let reader;
  const hash=createHash('sha256');
  async function walk(p,depth) {
    if (++visited>50000 || depth>48) throw Error('limit');
    const s=await fs.lstat(p);
    if (s.isSymbolicLink()) throw Error('link');
    // Renaming an intact folder changes its path and its own ctime.
    hash.update(JSON.stringify([path.relative(root,p),s.dev,s.ino,s.size,depth?s.ctimeMs:0,s.mtimeMs]));
    if (s.isDirectory()) {
      const rows=await reader?.request('leftovers',{path:p});
      if(rows===false) throw Error('protected');
      const names=Array.isArray(rows)?rows:await fs.readdir(p);
      if(names.length+visited>50000) throw Error('limit');
      for (const name of names.sort()) {
        if(!name || name==='.' || name==='..' || /[\\/:]/.test(name)) throw Error('invalid entry');
        await walk(path.join(p,name),depth+1);
      }
    } else if (s.isFile()) {
      if (sample && sample.length<512 && p.length<260) sample.push(p);
      files++;
      size+=s.size;
      if (depth===1 && /\.exe$/i.test(p) && !/^unins/i.test(path.basename(p))) binary=true;
    } else throw Error('unknown');
  }
  await physical(root);
  reader=native.worker();
  try{await walk(root,0);}finally{reader?.close();}
  return { files,size,binary,stamp:hash.digest('hex') };
}

function candidates(app, rows, io) {
  const locations=new Map();
  const name=app.info.folder;
  const other=rows.filter(row=>!app.raw || identity(row)!==identity(app.raw));
  const shared=other.some(row=>describe(row,io).folder.toLowerCase()===name.toLowerCase());
  const used=other.flatMap(row=>{
    const {exe}=registeredExe(row);
    return [absolute(row.location),exe && path.dirname(exe)].filter(Boolean);
  });
  const protect=io.protection();
  function add(dir,kind) {
    if (locations.has(norm(dir))) return;
    const locked=kind==='shared' || shared || protect(dir,true) || app.uncertain || used.some(p=>overlaps(dir,p));
    locations.set(norm(dir),{dir,kind,locked});
  }
  if (app.info.dedicated) add(app.info.dir,'install');
  if (component(name)) {
    for (const [kind,root] of Object.entries(io.stores)) {
      if (!root || !absolute(root)) continue;
      add(path.join(root,name),kind);
      const publisher=app.info.publisher;
      if (component(publisher) && publisher.toLowerCase()!==name.toLowerCase()) {
        add(path.join(root,publisher,name),kind);
      }
    }
  }
  return [...locations.values()];
}

function createApps(io) {
  const apps=new Map();
  const missing=new Map();
  const vault=io.vault && recovery(io,{physical,snapshot,allowed:(r,rows)=>{
    if (!component(path.basename(r.dir))) return false;
    const raw=r.entry;
    if (raw) {
      const info=describe(raw,io);
      if (!info.force || !same(info.dir,r.dir)) return false;
      const live=rows.find(row=>identity(row)===identity(raw));
      if (live && JSON.stringify(live)!==JSON.stringify(raw)) return false;
      return candidates({raw,info},rows,io).some(t=>t.dir===r.dir && !t.locked);
    }
    const parent=path.dirname(r.dir);
    const bases=[...io.programs,...Object.values(io.stores).filter(Boolean)];
    if (!bases.some(p=>same(p,parent) || same(p,path.dirname(parent)) && component(path.basename(parent)))) return false;
    return !rows.some(row=>{
      const dir=absolute(row.location);
      return describe(row,io).folder.toLowerCase()===path.basename(r.dir).toLowerCase() || dir && overlaps(dir,r.dir);
    });
  }});
  let batch=new Map();
  const now=io.now || Date.now;
  async function list() {
    const readList=async()=>await io.listNative?.().catch(()=>null)??io.read();
    const [rows,paths]=await Promise.all([readList(),io.processes?.().catch(()=>null)]);
    const live=Array.isArray(paths)?paths.filter(p=>typeof p==='string' && path.isAbsolute(p)).map(norm):[];
    missing.clear();
    // Keep reviewed entries in this session so refreshing after an external
    // uninstall does not lose the name needed for a follow-up scan.
    const keys=new Set(rows.map(identity));
    const recent=[...apps.values()].filter(app=>app.raw && app.reviewed && !keys.has(identity(app.raw)));
    apps.clear();
    batch.clear();
    const items=[];
    for (const raw of rows.filter(visible)) {
      const id=randomUUID(), info=describe(raw,io);
      apps.set(id,{raw,info});
      const running=!!info.dir && io.programs.some(dir=>inside(info.dir,dir) && !same(info.dir,dir))
        && live.some(p=>p.startsWith(norm(info.dir)+path.sep));
      items.push({id,...info,running});
    }
    items.sort((a,b)=>b.size-a.size || a.name.localeCompare(b.name));
    for (const app of recent) {
      const id=randomUUID();
      apps.set(id,app);
      items.unshift({id,...app.info,removed:true});
    }
    let unavailable=false;
    if (vault) {
      try {
        const known=await vault.inventory(items.filter(i=>!i.removed && component(i.folder)));
        for (const info of known) missing.set(info.folder.toLowerCase(),info);
      } catch { unavailable=true; }
    }
    return {items,unavailable};
  }

  async function inspect(id) {
    const app=apps.get(id);
    if (!app) return null;
    const rows=await io.read();
    const live=app.raw && rows.find(row=>identity(row)===identity(app.raw));
    if (live && JSON.stringify(live)!==JSON.stringify(app.raw)) return null;
    return {app,installed:!!live,targets:candidates(app,rows,io)};
  }

  async function scan(id,notice) {
    batch.clear();
    const state=await inspect(id);
    if (!state) return {error:'stale'};
    const {app,installed,targets}=state;
    app.reviewed=true;
    const items=[];
    let force;
    for (const target of targets) {
      const {dir,kind}=target;
      try { await fs.lstat(dir); }
      catch(e) {
        if (e.code!=='ENOENT') items.push({dir,kind,locked:true});
        continue;
      }
      const token=randomUUID();
      const preview=app.uncertain && !io.protection()(dir,true) && kind!=='shared';
      const snap=target.locked && !preview ? null : await snapshot(dir).catch(()=>null);
      const locked=!!(target.locked || !snap || installed);
      const eligible=installed && kind==='install' && app.info.force && snap?.binary;
      if (eligible) force=token;
      if (snap) batch.set(token,{id,dir,kind,stamp:snap.stamp,eligible,locked,expires:now()+10*60000});
      items.push({dir,kind,locked,token:snap?token:null,size:snap?.size,files:snap?.files});
    }
    return {installed,items,force,notice};
  }

  async function uninstall(id) {
    const state=await inspect(id);
    if (!state) return {error:'stale'};
    if (!state.installed) return scan(id);
    const {info,raw}=state.app;
    batch.clear();
    const fallback=async()=>{
      await io.settings();
      return scan(id,'settings');
    };
    if (info.method==='settings') return fallback();
    const cmd=info.method==='msi' ? {exe:io.msiexec,args:['/x',raw.key,'/norestart']} : executable(raw);
    let code;
    try {
      await physical(cmd.exe,true);
      code=await io.launch(cmd);
    } catch { return fallback(); }
    const result=await scan(id);
    if (result.installed) result.notice=code===1602?'cancelled':code===0?'pending':'failed';
    else if (code===3010) result.notice='restart';
    return result;
  }

  async function move(id,tokens,force=false) {
    if (!Array.isArray(tokens) || !tokens.length || tokens.length>9 || new Set(tokens).size!==tokens.length ||
        (force && tokens.length!==1)) return {error:'stale'};
    const selected=tokens.map(t=>batch.get(t));
    batch.clear();
    if (selected.some(s=>!s || s.id!==id || s.expires<=now() || (force?!s.eligible:s.locked))) return {error:'stale'};
    let moved=0;
    for (const s of selected) {
      const [fresh,active]=await Promise.all([inspect(id),io.active()]);
      if (!Array.isArray(active) || active.some(p=>typeof p==='string' && p.toLowerCase().includes(norm(s.dir)+path.sep))) {
        return {error:moved?'partial':'running'};
      }
      const target=fresh?.targets.find(t=>t.dir===s.dir && t.kind===s.kind);
      if (!target || target.locked || fresh.installed!==force || s.expires<=now()) return {error:moved?'partial':'stale'};
      const sample=[];
      const checked=await snapshot(s.dir,sample).catch(()=>null);
      if (checked?.stamp!==s.stamp) return {error:moved?'partial':'stale'};
      if (sample.length && io.holders && (await io.holders(sample)).length) {
        return {error:moved?'partial':'running'};
      }
      let values;
      try {
        const hold=vault?.hold || io.hold;
        values=await hold({dir:s.dir,name:fresh.app.info.name,kind:s.kind,
          snap:checked,entry:force?fresh.app.raw:undefined});
        moved++;
      }
      catch { return {error:moved?'partial':'denied'}; }
      if (force) {
        try {
          const missing=await fs.lstat(s.dir).then(()=>false,e=>e.code==='ENOENT');
          if (!missing) return {error:'denied'};
          await io.forget(fresh.app.raw,s.dir,values);
        }
        catch { return scan(id,'orphan'); }
      }
    }
    return scan(id,force?'forced':'moved');
  }

  async function orphans(query='') {
    if (typeof query!=='string' || query && !component(query)) return {error:'badName'};
    const rows=await io.read(), found=new Map();
    batch.clear();
    for (const [id,a] of apps) if (!a.raw) apps.delete(id);
    const installed=new Set(rows.map(row=>describe(row,io).folder.toLowerCase()));
    const consider=(info,uncertain)=>{
      const k=info.folder.toLowerCase();
      if (!component(info.folder) || restricted.test(info.folder) || installed.has(k) ||
          query && k!==query.toLowerCase() || found.has(k)) return;
      found.set(k,{info:{...info,force:false,removed:true},uncertain});
    };
    for (const info of missing.values()) consider(info,false);
    for (const a of apps.values()) if (a.raw && a.reviewed) consider(a.info,false);
    // Unregistered folders can be portable software. Unknown candidates
    // cannot be moved, even if the renderer submits their opaque tokens.
    let partial=false;
    try {
      await physical(io.user);
      for (const d of await fs.readdir(io.user,{withFileTypes:true})) {
        if (!d.isDirectory() || d.isSymbolicLink()) continue;
        const dir=path.join(io.user,d.name);
        if (!rows.some(row=>absolute(row.location) && overlaps(absolute(row.location),dir))) {
          consider({name:d.name,folder:d.name,publisher:'',dir,dedicated:true},true);
        }
      }
    } catch(e) { partial=e.code!=='ENOENT'; }
    if (query) consider({name:query,folder:query,publisher:'',dir:null,dedicated:false},true);
    const items=[];
    for (const a of found.values()) {
      const id=randomUUID(),info=a.info;
      const dirs=candidates(a,[],io).map(t=>t.dir);
      const present=[];
      for (const dir of dirs) {
        try { await physical(dir); present.push(dir); } catch(e) { if (e.code!=='ENOENT') partial=true; }
      }
      if (!present.length) continue;
      apps.set(id,a);
      items.push({id,...info,uncertain:a.uncertain,locations:present.length});
    }
    return {items,partial};
  }

  async function locks(id,token) {
    const s=batch.get(token);
    if (!s || s.id!==id || s.expires<=now()) return {error:'stale'};
    const files=[];
    const snap=await snapshot(s.dir,files).catch(()=>null);
    if (snap?.stamp!==s.stamp) return {error:'stale'};
    const holders=files.length ? await io.holders(files) : [];
    return {holders,checked:files.length,partial:files.length<snap.files,dir:s.dir};
  }

  async function queue(ids,notify,stopped) {
    if (!Array.isArray(ids) || !ids.length || ids.length>30 || new Set(ids).size!==ids.length ||
        ids.some(id=>!apps.get(id)?.raw || apps.get(id).info.method==='settings')) return {error:'stale'};
    const entries=[];
    for (const id of ids) {
      if (stopped()) break;
      notify({id,done:entries.length,count:ids.length});
      const result=await uninstall(id).catch(()=>({error:'failed'}));
      const status=result.error || result.notice || (result.installed?'pending':'removed');
      entries.push({id,status,removed:result.installed===false,folders:result.items?.length || 0});
      if (status!=='removed') break; // don't stack wizards, ignore a cancellation or force an app
    }
    batch.clear();
    return {entries,skipped:ids.length-entries.length};
  }

  async function reveal(id,token) {
    const s=batch.get(token);
    if (!s || s.id!==id || s.expires<=now()) return {error:'stale'};
    await physical(s.dir);
    await io.reveal(s.dir);
    return {};
  }
  return { list, orphans, locks, queue, icons:()=>iconsFor(new Map(apps),io.icons,physical),
    recovery:days=>vault.report(days), recover:(id,op)=>vault.finish(id,op),
    scan:id=>scan(id), uninstall, force:(id,token)=>move(id,[token],true),
    recycle:(id,tokens)=>move(id,tokens), reveal, settings:async()=>{await io.settings();return {};} };
}
module.exports={createApps};
