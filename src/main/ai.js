'use strict';
// AI findings have their own snapshot, separate from Windows cleanup, Docker
// and scheduled jobs. No directory or file name received over IPC is deleted.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const {readable}=require('./content-safety');
const {createReader}=require('./metadata');
const {createIndex}=require('./model-versions');
const { run } = require('./util');

const key = p => path.resolve(p).toLowerCase();
const under = (p, root) => {
  const from=key(root);
  return key(p)===from || key(p).startsWith(from.endsWith(path.sep)?from:from+path.sep);
};
const identity = s => s.dev + ':' + s.ino;
const fingerprint = s => [identity(s), s.size, s.mtimeNs, s.ctimeNs, s.nlink].join(':');
const digest = s => crypto.createHash('sha256').update(s).digest('hex');
const stat = p => fsp.lstat(p, { bigint: true });
const model = /\.(gguf|safetensors|ckpt|onnx|pt|pth|bin|ggml|tflite)$/i;
const blobName = /^(?:sha256-)?[a-f0-9]{64}$/i;
const unfinished = /(?:\.incomplete|\.partial|\.part|\.crdownload|-partial(?:-\d+)?)$/i;
const temp = /(?:\.tmp|\.bak|\.orig|\.old|\.backup|\.swp|~)$|^(?:tmp|temp|debug|scratch|test_output)[_-].*\.(?:py|js|ts|ps1|txt|log|png)$/i;
const outputs = new Set(['test-results','playwright-report','.playwright-mcp','cypress-screenshots','.agent-tmp','.codex-tmp','.claude-tmp']);
const skip = new Set(['.git','node_modules','.venv','venv','vendor','target','.svn','.hg','.ssh','.aws','secrets']);
const cacheNames = ['Cache','Code Cache','GPUCache'];
const apps = ['Cursor','Windsurf'];

// A cache directory is not itself permission to remove arbitrary descendants.
// Match Chromium's disk-cache data and index files, never scripts or documents.
function cacheEntry(rel) {
  const parts = rel.split(path.sep);
  const file = parts.pop();
  if (!parts.every(s => /^(cache_data|js|wasm|index-dir)$/i.test(s))) return false;
  return /^(index|the-real-index|data_[0-3]|f_[0-9a-f]{6,}|[0-9a-f]{16}_[0-9s])$/i.test(file);
}

async function plainDirectory(dir) {
  const s = await stat(dir);
  if (!s.isDirectory() || s.isSymbolicLink() || key(await fsp.realpath(dir)) !== key(dir)) return null;
  return identity(s);
}

function targets(home, roaming, env, cfg) {
  const dirs = [];
  const add = (tool, kind, dir, risk = 'protected', group = 'tools', extra = {}) => {
    if (dir && path.isAbsolute(dir)) dirs.push({ tool, kind, dir: path.resolve(dir), risk, group, ...extra });
  };
  for (const tool of apps) {
    for (const name of cacheNames) add(tool,'cache',path.join(roaming,tool,name),'safe');
    add(tool,'log',path.join(roaming,tool,'logs'),'review');
    add(tool,'workspace',path.join(roaming,tool,'User','workspaceStorage'));
  }
  const codex = env.CODEX_HOME || path.join(home,'.codex');
  const claude = env.CLAUDE_CONFIG_DIR || path.join(home,'.claude');
  for (const [tool, root, entries] of [
    ['Codex',codex,{ log:'log', shell_snapshots:'snapshot', sessions:'history', archived_sessions:'history', tmp:'temporary' }],
    ['Claude Code',claude,{ debug:'log', projects:'history', 'file-history':'snapshot', 'paste-cache':'temporary' }],
    ['Gemini CLI',path.join(home,'.gemini'),{ tmp:'history', history:'history' }],
    ['Antigravity',path.join(roaming,'Antigravity'),{ logs:'log','User/workspaceStorage':'workspace' }],
  ]) {
    for (const [name,kind] of Object.entries(entries)) {
      add(tool,kind,path.join(root,name),['log','temporary'].includes(kind)?'review':'protected');
    }
  }
  const hf = env.HF_HOME || path.join(env.XDG_CACHE_HOME || path.join(home,'.cache'),'huggingface');
  for (const [tool,dir] of [
    ['Ollama',env.OLLAMA_MODELS || path.join(home,'.ollama','models')],
    ['Hugging Face',env.HF_HUB_CACHE || env.HUGGINGFACE_HUB_CACHE || path.join(hf,'hub')],
    ['Hugging Face',path.join(hf,'xet')],
    ['LM Studio',path.join(home,'.lmstudio','models')],
    ['LM Studio',path.join(home,'.cache','lm-studio','models')],
  ]) add(tool,'model',dir,'info','models');
  for (const [tool, root] of [['ComfyUI','ComfyUI'],['Stable Diffusion','stable-diffusion-webui']]) {
    add(tool,'model',path.join(home,root,'models'),'info','models');
    add(tool,'output',path.join(home,root,tool==='ComfyUI'?'output':'outputs'),'protected','models');
  }
  for (const p of cfg.models) add(path.basename(p),'model',p,'info','models',{ custom:true });
  return dirs;
}

async function gitEvidence(dir, signal) {
  const git = (...args) => run('git', ['--no-optional-locks','-c','core.fsmonitor=false','-C',dir,...args], { timeout:5000 });
  const [status,trees] = await Promise.all([
    git('status','--porcelain=v1','--untracked-files=all','-z'),
    git('worktree','list','--porcelain','-z'),
  ]);
  signal.throwIfAborted();
  if (status.failed || trees.failed) return { state:'unknown', untracked:new Set() };
  const files = status.stdout.split('\0').filter(Boolean);
  const untracked = new Set(files.filter(x=>x.startsWith('?? ')).map(x=>key(path.join(dir,x.slice(3)))));
  const tree = trees.stdout.split('\0\0').find(s=>s.startsWith('worktree ') && key(s.split('\0')[0].slice(9))===key(dir));
  const state = tree?.includes('\0locked')?'locked':files.length?'changes':'clean';
  const branch=tree?.split('\0').find(s=>s.startsWith('branch '))?.slice(7).replace(/^refs\/heads\//,'');
  return { state:tree?state:'unknown', untracked, branch:branch || tree?.split('\0').find(s=>s.startsWith('HEAD '))?.slice(5,15) };
}

async function running(tool) {
  if (!apps.includes(tool) || process.platform !== 'win32') return true;
  const r = await run(path.join(process.env.SystemRoot, 'System32', 'tasklist.exe'),
    ['/FI','IMAGENAME eq '+tool+'.exe','/FO','CSV','/NH'], { timeout:5000 });
  return r.failed || r.stdout.toLowerCase().includes(tool.toLowerCase()+'.exe');
}

function createInventory({home=os.homedir(), roaming=process.env.APPDATA || path.join(home,'AppData','Roaming'),
  env=process.env, inUse=running, limit=60000, now=Date.now, monitorOnly=false}={}) {
  let snapshot;
  const invalidate = () => { snapshot = null; };

  // General cleanup routes must not become an alternative way of removing
  // reviewed AI findings. Protect whole stores, including excluded locations.
  function protection(config={}) {
    const cfg={models:[],projects:[],...config};
    const roots=[
      ...targets(home,roaming,env,cfg).map(t=>t.dir), ...cfg.projects,
      ...[...apps,'Antigravity'].map(tool=>path.join(roaming,tool)),
      env.CODEX_HOME || path.join(home,'.codex'),
      env.CLAUDE_CONFIG_DIR || path.join(home,'.claude'),
      path.join(home,'.gemini'),
    ].map(key);
    return (p,recursive=false)=>{
      const value=key(p);
      return roots.some(root=>value===root || value.startsWith(root.endsWith(path.sep)?root:root+path.sep) ||
        (recursive && root.startsWith(value.endsWith(path.sep)?value:value+path.sep)));
    };
  }

  async function scan(config = {}, signal = new AbortController().signal, notify = () => {}) {
    const cfg = { projects:[], models:[], exclude:[], ignored:[], ...config };
    const locations=targets(home,roaming,env,cfg);
    const codex=env.CODEX_HOME || path.join(home,'.codex');
    let autoRoot, codexIncomplete=false;
    if (path.isAbsolute(codex) && !cfg.exclude.some(d=>under(codex,d))) {
      try {
        if (await plainDirectory(codex)) {
          for (const name of await fsp.readdir(codex)) {
            if (/^logs(?:_\d+)?\.sqlite(?:-wal|-shm|-journal)?$/i.test(name))
              locations.push({dir:path.join(codex,name),group:'tools',kind:'sqlite',tool:'Codex',risk:'protected'});
            if (name==='worktrees') autoRoot=path.join(codex,name);
          }
        }
      } catch (e) { codexIncomplete=e.code!=='ENOENT'; }
    }
    const readOnly=[...cfg.projects,...locations.filter(t=>t.kind!=='cache').map(t=>t.dir)];
    const items = [], actions = new Map(), candidates = new Map(), errors = [];
    const usage = {}, uncertain = new Set();
    if (codexIncomplete) uncertain.add('Codex');
    const seen = new Map(), visited = new Set(), shared = [], gitCache = new Map();
    const ignored = new Set(cfg.ignored.map(v=>v.id));
    const excluded = p => cfg.exclude.some(dir=>under(p,dir));
    const batch = crypto.randomUUID();
    let count = 0, truncated = false, lastReport = 0;

    function warn(dir, reason) {
      if (errors.length < 30) errors.push({ path:dir, reason });
    }
    function tick(tool) {
      signal.throwIfAborted();
      if (Date.now()-lastReport>160) { notify({ count, tool }); lastReport=Date.now(); }
      if (++count > limit) truncated = true;
      return !truncated;
    }
    // Never follow symlinks or junctions. A hard-linked file contributes bytes
    // once and is never eligible for cache removal.
    const reader=createReader(signal);
    async function measure(t) {
      signal.throwIfAborted();
      const dir = t.dir;
      if (truncated || excluded(dir) || visited.has(key(dir))) return;
      const item = { id:digest(t.group+'|'+key(dir)), group:t.group, kind:t.kind, tool:t.tool,
        risk:t.risk, path:dir, size:0, reclaimable:0, files:0, modified:0, branch:t.branch, git:t.git || '', partial:false };
      if (ignored.has(item.id) && t.group==='projects') return;
      if (t.kind==='model') {
        item.weights=[];
        item.downloads={files:0,size:0};
        item.pendingFiles=[];
        item.tags=[];
      }
      const index=t.kind==='model' && !monitorOnly ? createIndex(t.tool,dir) : null;
      const allowed = [];
      const overlapping=t.kind==='cache' && readOnly.some(p=>under(p,dir)||under(dir,p));
      let rootId;
      try {
        const base = await stat(dir);
        if (base.isSymbolicLink()) { warn(dir,'link'); return; }
        if (base.isDirectory() && t.kind!=='sqlite') rootId = await plainDirectory(dir);
        else if (base.isFile() && (t.group==='projects'||t.kind==='sqlite')) rootId = await plainDirectory(path.dirname(dir));
        if (!rootId) { warn(dir,'link'); return; }
        const pending = [{p:dir,info:base}];
        while (pending.length && !truncated) {
          const {p,info} = pending.pop();
          if (!tick(t.tool) || excluded(p)) { if(index) item.partial=true; continue; }
          try {
            if(info?.blocked){
              if(index && (info.flags&0x400)) await index.link(p);
              else item.partial=true;
              continue;
            }
            if(!info){item.partial=true;continue;}
            const s=info;
            if (s.isSymbolicLink()) { if (index) await index.link(p); continue; }
            if (s.isDirectory()) {
              if (visited.has(key(p))) continue;
              visited.add(key(p));
              if(!await plainDirectory(p)){item.partial=true;continue;}
              const children=(await fsp.readdir(p)).filter(n=>n!=='.git')
                .map(name=>path.join(p,name)).filter(child=>!excluded(child));
              const remaining=Math.max(0,limit-count-pending.length);
              const chosen=children.slice(-Math.max(1,remaining+1));
              for(let start=0;start<chosen.length;start+=256){
                const paths=chosen.slice(start,start+256);
                const rows=await reader.batch(paths);
                paths.forEach((file,i)=>pending.push({p:file,info:rows[i]}));
              }
              continue;
            }
            if (!s.isFile() || (s.size===0n && !index)) continue;
            const id=identity(s), size=Number(s.size), prior=seen.get(id);
            if (index) await index.file(p,id,size,Number(s.nlink));
            if (prior) {
              if (prior !== p && shared.length<300) shared.push({paths:[prior,p],size,kind:'shared'});
              continue;
            }
            seen.set(id,p);
            item.size+=size; item.files++;
            if (monitorOnly) continue;
            item.modified=Math.max(item.modified,Number(s.mtimeMs));
            const file={ path:p, size, stamp:fingerprint(s) };
            if (t.kind==='cache' && !overlapping && s.nlink===1n && cacheEntry(path.relative(dir,p))) {
              allowed.push(file); item.reclaimable+=size;
            }
            const name=path.basename(p);
            const weight=t.kind==='model' && (model.test(name) || blobName.test(name));
            if (t.kind==='model') {
              // Store-level totals count physical files once. Expose tags by
              // manifest path, without assigning shared blobs to each tag.
              const rel=path.relative(dir,p);
              if (t.tool==='Ollama' && rel.startsWith('manifests'+path.sep) && item.tags.length<40) {
                const names=rel.split(path.sep);
                item.tags.push(names.slice(2,-1).join('/')+':'+names.at(-1));
              }
              const pendingDownload=unfinished.test(name);
              if (pendingDownload) {
                item.downloads.files++; item.downloads.size+=size;
                item.pendingFiles.push({path:p,size,modified:Number(s.mtimeMs)});
                item.pendingFiles.sort((a,b)=>b.size-a.size);
                if(item.pendingFiles.length>100) item.pendingFiles.pop();
              }
              if (weight || pendingDownload) {
                item.weights.push({path:p,size,modified:Number(s.mtimeMs),pending:pendingDownload});
                item.weights.sort((a,b)=>Number(b.pending)-Number(a.pending) || b.size-a.size);
                if (item.weights.length>20) item.weights.pop();
              }
            }
            if (weight ||
                (t.group==='projects' && t.kind==='output' && /\.(png|jpe?g|webm|mp4|zip)$/i.test(name))) {
              if (!candidates.has(size)) candidates.set(size,[]);
              candidates.get(size).push(file);
            }
          } catch { item.partial=true; }
        }
        item.partial ||= truncated;
        if (item.partial) warn(dir,'partial');
        if (t.group!=='projects' && !t.custom) usage[t.tool]=(usage[t.tool] || 0)+item.size;
        if (monitorOnly) return;
        if (index) Object.assign(item,await index.results());
        if (item.size===0 && t.kind!=='worktree' && !item.versionCount) return;
        if (t.kind==='cache') {
          if (!allowed.length || item.partial) {
            item.risk='review'; item.reclaimable=0;
          } else actions.set(item.id,{ rootId, dir, tool:t.tool, allowed });
        }
        items.push(item);
      } catch (e) {
        signal.throwIfAborted();
        if (e.code!=='ENOENT' || t.group==='projects' || cfg.models.includes(dir)) warn(dir,'unavailable');
      }
    }

    try {
      for (const t of locations) {
        if (t.custom && monitorOnly) continue;
        const before=errors.length;
        await measure(t);
        // Never compare a tool if even one of its roots was cut short.
        if (truncated || errors.length!==before || errors.length>=30) uncertain.add(t.tool);
      }
      for (const name of uncertain) delete usage[name];
      signal.throwIfAborted();
      if (monitorOnly) return { usage };
      const roots=[...cfg.projects];
      if (autoRoot && !roots.some(p=>under(autoRoot,p))) roots.push(autoRoot);
      for (const root of roots) {
        const automatic=root===autoRoot && !cfg.projects.includes(root);
        const queue = [{ dir:root, project:root, repo:null }];
        while (queue.length && !truncated) {
          const {dir,project,repo}=queue.pop();
          if (excluded(dir) || visited.has(key(dir)) || !tick('Git')) continue;
          try {
            if (!await plainDirectory(dir)) { warn(dir,'link'); continue; }
            const entries=await fsp.readdir(dir,{withFileTypes:true});
            const marker=entries.find(e=>e.name==='.git');
            const top=marker?dir:project;
            let git=repo;
            if (!automatic && marker && !marker.isSymbolicLink()) {
              if (!gitCache.has(dir)) gitCache.set(dir,await gitEvidence(dir,signal));
              git=gitCache.get(dir);
            }
            const record = (p,kind,risk)=>measure({ dir:p, group:'projects', tool:path.basename(top), kind,risk,
              branch:git?.branch, git:git?.untracked.has(key(p))?'untracked':git?.state || 'unknown' });
            if (marker?.isFile()) {
              await record(dir,'worktree','protected');
              continue;
            }
            if (automatic && (marker || path.relative(root,dir).split(path.sep).length>=3)) continue;
            visited.add(key(dir));
            for (const e of entries) {
              if (!tick('Git') || e.isSymbolicLink() || skip.has(e.name.toLowerCase())) continue;
              const p=path.join(dir,e.name);
              if (e.isDirectory()) {
                if (!automatic && outputs.has(e.name.toLowerCase())) await record(p,'output','review');
                else queue.push({dir:p,project:top,repo:git});
              } else if (!automatic && e.isFile() && temp.test(e.name)) await record(p,'temporary','review');
            }
          } catch (e) {
            signal.throwIfAborted();
            warn(dir,'unavailable');
          }
        }
      }
      signal.throwIfAborted();
      const pairs=[...candidates.values()].filter(a=>a.length>1);
      snapshot={ batch, actions, pairs, shared, expires:now()+30*60*1000 };
      notify({count,tool:'',done:true});
      return { batch, usage, expires:snapshot.expires, items:items.sort((a,b)=>b.size-a.size), errors, truncated, count,
        duplicates:shared, candidates:pairs.reduce((n,g)=>n+g.length,0) };
    } finally {reader.close();}
  }

  async function duplicates(batch, signal, notify=()=>{}) {
    if (!snapshot || snapshot.batch!==batch) throw Error('stale');
    const { pairs,shared }=snapshot;
    const groups=[...shared];
    let skipped=0, count=0;
    const available=await readable(pairs.flat().map(f=>f.path));
    for (const files of pairs) {
      const hashes=new Map();
      for (const f of files) {
        signal.throwIfAborted();
        notify({ count:++count, tool:'SHA-256' });
        try {
          if (!available.has(f.path) || !await plainDirectory(path.dirname(f.path)) || fingerprint(await stat(f.path))!==f.stamp) throw Error('changed');
          const hash=crypto.createHash('sha256');
          for await (const chunk of fs.createReadStream(f.path,{signal,highWaterMark:1024*1024})) hash.update(chunk);
          if (fingerprint(await stat(f.path))!==f.stamp) throw Error('changed');
          const hex=hash.digest('hex');
          if (!hashes.has(hex)) hashes.set(hex,[]);
          hashes.get(hex).push(f.path);
        } catch (e) {
          if (signal.aborted) throw e;
          skipped++;
        }
      }
      for (const [hash,paths] of hashes) {
        if (paths.length>1) groups.push({ paths, size:files[0].size, hash, kind:'duplicate' });
      }
    }
    if (snapshot?.batch!==batch) throw Error('stale');
    return {groups,skipped};
  }

  async function clean(batch, ids, notify=()=>{}) {
    if (!snapshot || snapshot.batch!==batch || now()>=snapshot.expires || !Array.isArray(ids) || !ids.length ||
        new Set(ids).size!==ids.length || !ids.every(id=>snapshot.actions.has(id))) throw Error('stale');
    const {actions}=snapshot;
    invalidate(); // single use, even on partial failure
    const results=[];
    for (const id of ids) {
      const a=actions.get(id);
      const result={id,tool:a.tool,removed:0,skipped:0,bytes:0};
      results.push(result);
      notify({tool:a.tool,count:results.length,total:ids.length});
      if (await inUse(a.tool)) {
        result.skipped=a.allowed.length;
        result.busy=true;
        continue;
      }
      for (const f of a.allowed) {
        try {
          const rel=path.relative(a.dir,f.path);
          if (!cacheEntry(rel) || !under(f.path,a.dir) ||
              await plainDirectory(a.dir)!==a.rootId || !await plainDirectory(path.dirname(f.path))) throw Error('changed');
          const s=await stat(f.path);
          if (!s.isFile() || s.nlink!==1n || fingerprint(s)!==f.stamp) throw Error('changed');
          await fsp.unlink(f.path);
          result.removed++;
          result.bytes+=f.size;
        } catch { result.skipped++; }
      }
    }
    return results;
  }
  return { scan, clean, duplicates, invalidate, protection };
}

module.exports={ createInventory };
