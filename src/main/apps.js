'use strict';
const path = require('node:path');
const fs = (process.versions.electron ? require('original-fs') : require('node:fs')).promises;
const { createHash, randomUUID } = require('node:crypto');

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
    dir, dedicated:!!dedicated, force, method:msi?'msi':direct?'exe':'settings' };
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
async function snapshot(root) {
  let files=0, size=0, visited=0, binary=false;
  const hash=createHash('sha256');
  async function walk(p,depth) {
    if (++visited>50000 || depth>48) throw Error('limit');
    const s=await fs.lstat(p);
    if (s.isSymbolicLink()) throw Error('link');
    hash.update(JSON.stringify([p,s.dev,s.ino,s.size,s.ctimeMs,s.mtimeMs]));
    if (s.isDirectory()) {
      for (const name of (await fs.readdir(p)).sort()) await walk(path.join(p,name),depth+1);
    } else if (s.isFile()) {
      files++;
      size+=s.size;
      if (depth===1 && /\.exe$/i.test(p) && !/^unins/i.test(path.basename(p))) binary=true;
    } else throw Error('unknown');
  }
  await physical(root);
  await walk(root,0);
  return { files,size,binary,stamp:hash.digest('hex') };
}

function candidates(app, rows, io) {
  const locations=new Map();
  const name=app.info.folder;
  const other=rows.filter(row=>identity(row)!==identity(app.raw));
  const shared=other.some(row=>describe(row,io).folder.toLowerCase()===name.toLowerCase());
  const used=other.flatMap(row=>{
    const {exe}=registeredExe(row);
    return [absolute(row.location),exe && path.dirname(exe)].filter(Boolean);
  });
  const protect=io.protection();
  function add(dir,kind) {
    if (locations.has(norm(dir))) return;
    const locked=kind==='shared' || shared || protect(dir,true) || used.some(p=>overlaps(dir,p));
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
  let batch=new Map();
  const now=io.now || Date.now;
  async function list() {
    const rows=await io.read();
    // Keep reviewed entries in this session so refreshing after an external
    // uninstall does not lose the name needed for a follow-up scan.
    const keys=new Set(rows.map(identity));
    const recent=[...apps.values()].filter(app=>app.reviewed && !keys.has(identity(app.raw)));
    apps.clear();
    batch.clear();
    const items=[];
    for (const raw of rows.filter(visible)) {
      const id=randomUUID(), info=describe(raw,io);
      apps.set(id,{raw,info});
      items.push({id,...info});
    }
    items.sort((a,b)=>b.size-a.size || a.name.localeCompare(b.name));
    for (const app of recent) {
      const id=randomUUID();
      apps.set(id,app);
      items.unshift({id,...app.info,removed:true});
    }
    return {items};
  }

  async function inspect(id) {
    const app=apps.get(id);
    if (!app) return null;
    const rows=await io.read();
    const live=rows.find(row=>identity(row)===identity(app.raw));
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
      const snap=target.locked ? null : await snapshot(dir).catch(()=>null);
      const locked=!snap || installed;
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
      if (!target || target.locked || fresh.installed!==force || s.expires<=now() ||
          (await snapshot(s.dir).catch(()=>null))?.stamp!==s.stamp) return {error:moved?'partial':'stale'};
      try { await io.trash(s.dir); moved++; }
      catch { return {error:moved?'partial':'denied'}; }
      if (force) {
        try {
          const missing=await fs.lstat(s.dir).then(()=>false,e=>e.code==='ENOENT');
          if (!missing) return {error:'denied'};
          await io.forget(fresh.app.raw,s.dir);
        }
        catch { return scan(id,'orphan'); }
      }
    }
    return scan(id,force?'forced':'moved');
  }

  async function reveal(id,token) {
    const s=batch.get(token);
    if (!s || s.id!==id || s.expires<=now()) return {error:'stale'};
    await physical(s.dir);
    await io.reveal(s.dir);
    return {};
  }
  return { list, scan:id=>scan(id), uninstall, force:(id,token)=>move(id,[token],true),
    recycle:(id,tokens)=>move(id,tokens), reveal, settings:async()=>{await io.settings();return {};} };
}
module.exports={createApps};
