'use strict';
// Disk usage analyser.
//
// One walk, three products: a size tree for the sunburst, the largest files,
// and size-collision groups that duplicate detection can refine. Walking a
// tree is the expensive part (measured ~29k files/s on this machine, so a
// full C: is 1.5-2.5 minutes) and doing it three times for three features
// would be three times the cost for the same bytes.
//
// Everything here is read-only. Deleting is cleaner.js's job.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const native=require('./native');
const projectIdentity=require('./project-identity');
const {readable}=require('./content-safety');

// Directories that are never worth walking: reparse points into other volumes,
// and system state that is either locked or meaningless to a size report.
const SKIP_DIRS = new Set([
  'System Volume Information',
  '$Recycle.Bin',
  '$RECYCLE.BIN',
  'Config.Msi',
  'Recovery',
  'DumpStack.log.tmp',
]);

const SKIP_FULL = [
  /^[A-Z]:\\Windows\\CSC$/i,
  /^[A-Z]:\\Windows\\ServiceProfiles/i,
  /\\AppData\\Local\\Application Data$/i, // legacy junction loop
  /\\AppData\\Local\\History$/i,
];

function fileStamp(st){
  return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs,st.nlink].join(':');
}

function shouldSkip(full, name) {
  if (SKIP_DIRS.has(name)) return true;
  return SKIP_FULL.some((re) => re.test(full));
}

// Directories a project regenerates from a manifest: delete them and the next
// install/build brings them back. The same kind of space as Docker's build
// cache, just scattered across every project the user ever cloned.
const PROJECT_JUNK = new Map([
  ['node_modules', 'node'],
  ['.venv', 'python'], ['venv', 'python'], ['__pycache__', 'python'],
  ['.pytest_cache', 'python'], ['.mypy_cache', 'python'], ['.tox', 'python'], ['.ruff_cache', 'python'],
  ['.next', 'web'], ['.nuxt', 'web'], ['.turbo', 'web'], ['.parcel-cache', 'web'], ['.angular', 'web'],
  ['bower_components', 'web'],
  ['.gradle', 'jvm'],
  ['.terraform', 'infra'],
]);
// `target` is Rust's and Maven's output dir but also a perfectly ordinary
// folder name, so it only counts when the manifest sits next to it.
const TARGET_MANIFESTS = new Map([['Cargo.toml', 'rust'], ['pom.xml', 'jvm']]);

function projectKind(name, siblingNames) {
  const k = PROJECT_JUNK.get(name);
  if (k) return k;
  if (name === 'target') {
    for (const [manifest, kind] of TARGET_MANIFESTS) if (siblingNames.has(manifest)) return kind;
  }
  return null;
}

// Coarse buckets for the extension breakdown, so ".mkv" and ".mp4" read as
// one kind of thing at a glance.
const EXT_KIND = {
  video: ['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm', '.m4v', '.ts', '.mpg', '.mpeg'],
  image: ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.heic', '.tif', '.tiff', '.raw', '.cr2', '.nef', '.psd', '.svg'],
  audio: ['.mp3', '.flac', '.wav', '.aac', '.m4a', '.ogg', '.wma'],
  archive: ['.zip', '.7z', '.rar', '.gz', '.tgz', '.tar', '.bz2', '.xz', '.zst', '.cab'],
  disk: ['.iso', '.img', '.vhd', '.vhdx', '.vmdk', '.qcow2', '.vdi', '.wim', '.esd'],
  package: ['.msi', '.exe', '.appx', '.msix', '.nupkg', '.whl', '.jar', '.deb', '.rpm', '.apk', '.dmg', '.asar'],
  document: ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.txt', '.md', '.epub'],
  code: ['.js', '.ts', '.tsx', '.jsx', '.py', '.java', '.c', '.cpp', '.h', '.cs', '.go', '.rs', '.rb', '.php', '.json', '.html', '.css', '.vue', '.map'],
  database: ['.db', '.sqlite', '.sqlite3', '.mdf', '.ldf', '.ibd', '.frm', '.bak'],
  log: ['.log', '.dmp', '.etl', '.evtx'],
  binary: ['.dll', '.so', '.lib', '.pdb', '.obj', '.o', '.node', '.pyd', '.bin', '.dat', '.pak'],
};
const EXT_TO_KIND = new Map();
for (const [kind, exts] of Object.entries(EXT_KIND)) for (const e of exts) EXT_TO_KIND.set(e, kind);

/** Cancellation token shared with the caller. */
class Cancel {
  constructor() {
    this.cancelled = false;
  }
  pause(value) {
    this.paused=!!value && !this.cancelled;
    if(!this.paused) this.resume?.();
  }
  async ready(){
    if(this.paused) await new Promise(resolve=>{this.resume=resolve;});
  }
  cancel() {
    this.pause(false);
    this.cancelled = true;
  }
}

/**
 * Walk a tree, collecting a size tree plus the largest files.
 *
 * The whole tree is kept, not just the first few levels. An earlier version
 * folded everything below level 4 into its ancestor to keep the result small,
 * and the effect in the UI was that drilling into a fourth-level folder showed
 * "no subfolders" for a folder that plainly had them. Measured on
 * AppData\Local (160k dirs): the full tree costs ~48 MB of heap in the main
 * process, which is fine to hold; what is NOT fine is shipping it over IPC
 * (~27 MB serialised) or keeping a copy in the renderer. So the walk keeps
 * everything, and prune() cuts a view of the right depth for each request.
 *
 * @param {string} root       directory to walk
 * @param {object} opts
 * @param {number} opts.topFiles   how many large files to track
 * @param {Cancel} opts.cancel     cancellation token
 * @param {function} opts.onProgress called with {files, dirs, bytes, current}
 */
async function analyze(root, opts = {}) {
  const topN = opts.topFiles ?? 200;
  const cancel = opts.cancel || new Cancel();
  const onProgress = opts.onProgress;

  if(opts.native!==false && !opts.legacy && !cancel.cancelled){
    const engine=require('./native-analysis');
    const start=Date.now();
    const resolved=path.resolve(root);
    if(cancel.paused) await cancel.ready();
    if(!cancel.cancelled){
      native.engine('unavailable');
      const result=await engine.walk(resolved,topN,cancel,onProgress);
      if(result)native.engine('rust');
      if(result)return engine.hydrate(result,resolved,fileStamp,projectKind,EXT_TO_KIND,cancel,start);
    }
  }
  // Electron patches fs so a .asar archive behaves like a directory — and in
  // that mode stat() reports its size as ZERO. Measured: app.asar came back as
  // 0 bytes with the shim and 167,458 without it. Every Electron app on the
  // user's disk (VS Code, Slack, Discord…) ships one, so leaving the shim on
  // silently under-reports all of them. noAsar turns archives back into the
  // ordinary files they are on disk, which is what a size report wants.
  const hadNoAsar = process.noAsar;
  process.noAsar = true;

  if(opts.native!==false)native.engine('fallback');
  const reader=opts.native===false?null:native.worker(cancel);
  const started = Date.now();
  let files = 0;
  let dirs = 0;
  let bytes = 0;
  let lastTick = 0;

  // Min-heap would be tidier; for 200 entries a sorted splice is simpler and
  // the comparison cost is nothing next to the I/O.
  const links=new Set(), specials=new Map();
  let previewCount=0;
  const largest = [];
  let smallestKept = 0;

  // size -> [paths]; the cheap half of duplicate detection. Files with a unique
  // size cannot be duplicates, so only collisions ever need hashing.
  const bySize = new Map();

  // ext -> {size, count}: the "what kind of files" breakdown, free with the walk.
  const byExt = new Map();

  // Regenerable project directories, outermost only — a node_modules inside
  // another node_modules is already counted by its parent.
  const projects = [];

  const makeNode = (name, full) => ({
    name,
    path: full,
    size: 0, allocated:0, links:0, sparse:0, cloud:0, partial:false,
    files: 0,
    children: [],
  });

  const rootNode = makeNode(path.basename(root) || root, root);

  async function walk(dir, node, inProject) {
    if(cancel.paused) await cancel.ready();
    if (cancel.cancelled) return;

    let entries;
    try {
      entries = await native.entries(reader,dir);
    } catch {
      node.partial=node.unreadable=true;
      if(inProject) inProject.partial=true;
      return; // permission denied, vanished, locked
    }
    dirs += 1;

    // Only built when a `target` dir is present: that is the one case where
    // the sibling list decides anything.
    let siblingNames = null;

    for (const e of entries) {
      if(cancel.paused) await cancel.ready();
      if (cancel.cancelled) return;
      const full = path.join(dir, e.name);

      if (inProject && e.name==='.git') inProject.repository=true;
      if (e.isSymbolicLink()) continue; // never follow: junction loops are real

      if (e.isDirectory()) {
        if (shouldSkip(full, e.name)) continue;
        const child = makeNode(e.name, full);

        let kind = null;
        if (!inProject) {
          if (e.name === 'target' && !siblingNames) siblingNames = new Set(entries.filter(x=>x.isFile() && !x.isSymbolicLink()).map(x => x.name));
          const expected=projectKind(e.name,siblingNames || new Set());
          // An unrecognized native classification must not create a removal target.
          kind=e.project===undefined || e.project===expected ? expected : null;
        }

        const evidence=kind?{newest:0,members:[]}:inProject;
        await walk(full, child, evidence);
        node.size += child.size;
        node.files += child.files;
        // Empty directories carry no information for a size report.
        if(cancel.cancelled) return;
        node.allocated+=child.allocated;
        node.links+=child.links;
        node.partial ||= child.partial;
        if (child.size || child.partial || child.links) node.children.push(child);
        if(onProgress && child.size && previewCount<150 && (node===rootNode || previewCount<8 || Date.now()-lastTick>100)){
          previewCount++;
          lastTick=Date.now();
          onProgress({files,dirs,bytes,current:dir,branch:{path:full,size:child.size,files:child.files,partial:child.partial,
            children:child.children.slice(0,8).map(c=>({name:c.name,size:c.size}))}});
        }

        if (kind && child.size > 0) {
          let stamp='',mtime=evidence.newest;
          try {
            const st=await fsp.lstat(full,{bigint:true});
            if (st.isDirectory() && !st.isSymbolicLink()) stamp=[st.dev,st.ino,st.mtimeNs].join(':');
            mtime=Math.max(mtime,Number(st.mtimeMs));
          } catch { evidence.partial=true; }
          projects.push({ path: full, project: dir, kind, size: child.size, files: child.files, mtime, stamp,
            scope:projectIdentity.scope(evidence.members),protected:!stamp || !!evidence.partial || !!evidence.repository });
        }
      } else if (e.isFile()) {
        let st;
        try {
          const info=e.nativeStat || await fsp.lstat(full,{bigint:true});
          if (!info.isFile()) throw Error('changed');
          if(inProject){
            if(inProject.members.length>=300000)inProject.partial=true;
            else inProject.members.push(projectIdentity.member(full,info));
          }
          if(info.nlink>1n){
            const id=info.dev+':'+info.ino;
            if(inProject) inProject.partial=true;
            if(links.has(id)){node.links++;continue;}
            links.add(id);
          }
          st={size:Number(info.size),mtimeMs:Number(info.mtimeMs),linked:info.nlink>1n,raw:info};
          const allocated=Number(info.blocks)*512;
          if(!Number.isSafeInteger(allocated)||allocated<0) node.partial=true;
          else {
            node.allocated+=allocated;
            if(process.platform==='win32' && allocated<st.size && (st.size>=1024 || full.toLowerCase().includes('onedrive')))
              specials.set(full,node);
          }
          if (inProject) inProject.newest=Math.max(inProject.newest,st.mtimeMs);
        } catch {
          node.partial=true;
          if (inProject) inProject.partial=true;
          continue;
        }
        const sz = st.size;
        node.size += sz;
        node.files += 1;
        files += 1;
        bytes += sz;

        const ext = path.extname(e.name).toLowerCase();
        const slot = byExt.get(ext);
        if (slot) {
          slot.size += sz;
          slot.count += 1;
        } else {
          byExt.set(ext, { size: sz, count: 1 });
        }

        if (sz > smallestKept || largest.length < topN) {
          const rec = { path: full, size: sz, mtime: st.mtimeMs, linked:st.linked, stamp:e.nativeStat?'':fileStamp(st.raw) };
          const at = largest.findIndex((x) => x.size < sz);
          if (at === -1) largest.push(rec);
          else largest.splice(at, 0, rec);
          if (largest.length > topN) largest.pop();
          smallestKept = largest.length ? largest[largest.length - 1].size : 0;
        }

        // Only track sizes worth de-duplicating; tiny files dominate the map
        // and are never worth reclaiming.
        if (!st.linked && sz >= 1048576) {
          const list = bySize.get(sz);
          if (list) list.push(full);
          else bySize.set(sz, [full]);
        }

        const now = Date.now();
        if (onProgress && now - lastTick > 120) {
          lastTick = now;
          onProgress({ files, dirs, bytes, current: dir });
        }
      }
    }
  }

  try {
    await walk(root, rootNode, false);
    // Only Node's own identity stamp can authorize later moves. Native
    // enumeration is a read-only hint and never supplies that authorization.
    for(const rec of largest){
      if(cancel.cancelled) break;
      if(rec.stamp) continue;
      const stat=await fsp.lstat(rec.path,{bigint:true}).catch(()=>null);
      if(stat?.isFile() && Number(stat.size)===rec.size && Number(stat.mtimeMs)===rec.mtime &&
          (stat.nlink>1n)===rec.linked) rec.stamp=fileStamp(stat);
    }
    if(specials.size && !cancel.cancelled){
      const flags=new Map();
      await readable([...specials.keys()],undefined,flags,cancel);
      for(const [file,parent] of specials){
        const flag=flags.get(file);
        if(flag===undefined) parent.attrUnknown=true;
        else if(flag&0x441000) parent.cloud++;
        else if(flag&0x200) parent.sparse++;
      }
    }
  } finally {
    reader?.close();
    // Restore, or the rest of the app loses its ability to read from inside
    // its own archive.
    process.noAsar = hadNoAsar;
  }

  // Sort every level once, at the end, largest first.
  const sortTree = (n) => {
    n.children.sort((a, b) => b.size - a.size);
    for(const c of n.children){
      sortTree(c);
      n.cloud+=c.cloud;n.sparse+=c.sparse;
      if(c.attrUnknown) n.attrUnknown=true;
    }
  };
  sortTree(rootNode);

  // Top extensions by size; everything past the cut is folded into one row so
  // the shares still add up to the total.
  const EXT_KEEP = 40;
  const exts = [...byExt.entries()]
    .map(([ext, v]) => ({ ext: ext || '', kind: EXT_TO_KIND.get(ext) || 'other', size: v.size, count: v.count }))
    .sort((a, b) => b.size - a.size);
  const extensions = exts.slice(0, EXT_KEEP);
  const rest = exts.slice(EXT_KEEP);
  if (rest.length) {
    extensions.push({
      ext: null,
      kind: 'rest',
      size: rest.reduce((a, b) => a + b.size, 0),
      count: rest.reduce((a, b) => a + b.count, 0),
      kinds: rest.length,
    });
  }

  projects.sort((a, b) => b.size - a.size);

  return {
    root: rootNode,
    largest: largest.slice(0, topN),
    sizeGroups: [...bySize.entries()].filter(([, v]) => v.length > 1),
    extensions,
    projects: projects.slice(0, 500),
    stats: { files, dirs, bytes, ms: Date.now() - started, cancelled: cancel.cancelled },
  };
}

/**
 * What changed between two analyses of the same root. Both sides are pruned
 * trees (see prune); comparison runs over the levels they share.
 *
 * Returns the folders whose size moved the most, with `status` telling the UI
 * whether a folder is new, gone or merely grew/shrank, plus a path->delta map
 * so the folder list can annotate rows in place.
 */
function diffTrees(prevRoot, curRoot, { depth = 2, limit = 40 } = {}) {
  const changes = [];
  const deltaByPath = {};

  const index = (node, level, into) => {
    if (level > depth) return;
    into.set(node.path, node);
    for (const c of node.children || []) index(c, level + 1, into);
  };
  const prev = new Map();
  const cur = new Map();
  index(prevRoot, 0, prev);
  index(curRoot, 0, cur);

  for (const [p, n] of cur) {
    const old = prev.get(p);
    if (n.partial || old?.partial || (!old && prevRoot.partial)) continue;
    const delta = n.size - (old ? old.size : 0);
    deltaByPath[p] = delta;
    if (p === curRoot.path) continue;
    if (delta !== 0) {
      changes.push({ path: p, name: n.name, size: n.size, prevSize: old ? old.size : 0, delta, status: old ? 'changed' : 'new' });
    }
  }
  for (const [p, n] of prev) {
    if (cur.has(p) || p === prevRoot.path || n.partial || curRoot.partial) continue;
    deltaByPath[p] = -n.size;
    changes.push({ path: p, name: n.name, size: 0, prevSize: n.size, delta: -n.size, status: 'gone' });
  }

  // A child's change is already inside its parent's. Listing both would show
  // the same bytes twice, so drop a row whose parent is in the list with a
  // delta of the same sign and at least as large.
  const byPath = new Map(changes.map((c) => [c.path, c]));
  const parentOf = (p) => {
    const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
    return i > 0 ? p.slice(0, i) : null;
  };
  const top = changes.filter((c) => {
    const par = byPath.get(parentOf(c.path));
    if (!par) return true;
    const sameSign = Math.sign(par.delta) === Math.sign(c.delta);
    // Keep the child when it explains most of the parent's change: the deeper
    // row is the more useful one in that case.
    return !(sameSign && Math.abs(par.delta) > Math.abs(c.delta) * 1.5);
  });
  top.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  return {
    total: curRoot.partial || prevRoot.partial ? null : curRoot.size - prevRoot.size,
    changes: top.slice(0, limit),
    deltaByPath,
  };
}

/**
 * Copy of a subtree cut to `depth` levels of children.
 *
 * A node whose children were cut off is marked `more: true`, so the UI can
 * tell "leaf" from "not loaded yet" and ask for the rest when someone drills
 * in. Without the marker the two look the same, which is exactly the bug
 * this replaced.
 */
function prune(node, depth) {
  const out = {
    name: node.name,
    path: node.path,
    size: node.size,
    files: node.files,
    allocated:node.allocated, partial:node.partial, unreadable:node.unreadable,
    sparse:node.sparse,cloud:node.cloud,links:node.links,attrUnknown:node.attrUnknown,
    children: [],
    more: false,
  };
  if (!node.children.length) return out;
  if (depth <= 0) {
    out.more = true;
    return out;
  }
  out.children = node.children.map((c) => prune(c, depth - 1));
  return out;
}

/**
 * Locate a node by the exact path the tree handed out. Descends by prefix
 * rather than searching every node: on a whole-drive tree that is a handful
 * of comparisons per level instead of half a million.
 */
function findNode(root, target) {
  if (!root || typeof target !== 'string') return null;
  let n = root;
  while (n && n.path !== target) {
    const next = n.children.find((c) => {
      if (c.path === target) return true;
      const sep = c.path.endsWith(path.sep) ? '' : path.sep;
      return target.startsWith(c.path + sep);
    });
    n = next || null;
  }
  return n;
}

/**
 * Turn size collisions into confirmed duplicate groups.
 *
 * Hashing every candidate end-to-end is the obvious approach and the wrong
 * one: two 4 GB files that differ in their first block cost 8 GB of reads to
 * separate. Hash a 64 KB head first, and only files that still agree get the
 * full read.
 */
async function findDuplicates(sizeGroups, opts = {}) {
  const cancel = opts.cancel || new Cancel();
  const onProgress = opts.onProgress;
  const maxGroups = opts.maxGroups ?? 400;

  // Same reason as in analyze(): read archives as the files they are, not as
  // the directories Electron pretends they are.
  const hadNoAsar = process.noAsar;
  process.noAsar = true;

  const hasher=opts.native===false?null:native.worker(cancel);
  async function digest(file,size,head){
    const value=await hasher?.request('hash',{path:file,size,head},180000);
    if(cancel.cancelled) return null;
    if(value===undefined) return head?hashPart(file,Math.min(size,65536)):hashFull(file);
    return typeof value==='string' && /^[a-f0-9]{64}$/.test(value)?value:null;
  }
  const hashPart = (file, bytesToRead) =>
    new Promise((resolve) => {
      const h = crypto.createHash('sha256');
      const s = fs.createReadStream(file, { start: 0, end: bytesToRead - 1 });
      s.on('data', (d) => h.update(d));
      s.on('end', () => resolve(h.digest('hex')));
      s.on('error', () => resolve(null));
    });

  const hashFull = (file) =>
    new Promise((resolve) => {
      const h = crypto.createHash('sha256');
      const s = fs.createReadStream(file);
      s.on('data', (d) => h.update(d));
      s.on('end', () => resolve(h.digest('hex')));
      s.on('error', () => resolve(null));
    });

  // Biggest first: that is where the reclaimable space is.
  const candidates = sizeGroups
    .slice()
    .sort((a, b) => b[0] * (b[1].length - 1) - a[0] * (a[1].length - 1))
    .slice(0, maxGroups);

  const groups = [];
  let done = 0;

  try {
    const available=await readable(candidates.flatMap(([,paths])=>paths),undefined,null,cancel);
    for (const [size, paths] of candidates) {
      if (cancel.cancelled) break;

      // Stage 1: 64 KB head.
      const byHead = new Map();

      for (const p of paths) {
        if (cancel.cancelled) break;
        if (!available.has(p)) continue;
        const stat=await fsp.lstat(p).catch(()=>null);
        if(!stat?.isFile() || stat.nlink!==1 || stat.isSymbolicLink()) continue;
        const h = await digest(p,size,true);
        if (!h) continue;
        const l = byHead.get(h);
        if (l) l.push(p);
        else byHead.set(h, [p]);
      }

      // Stage 2: full hash, only for files that survived stage 1.
      for (const [head, sameHead] of byHead) {
        if (sameHead.length < 2) continue;
        if (cancel.cancelled) break;

        // A head match on a file that fits inside the head IS a full match.
        if (size <= 65536) {
          groups.push({ hash:head, size, paths: sameHead, wasted: size * (sameHead.length - 1) });
          continue;
        }
        const byFull = new Map();
        for (const p of sameHead) {
          if(cancel.cancelled) break;
          const h = await digest(p,size,false);
          if (!h) continue;
          const l = byFull.get(h);
          if (l) l.push(p);
          else byFull.set(h, [p]);
        }
        for (const [hash, same] of byFull) {
          if (same.length > 1) {
            groups.push({ hash, size, paths: same, wasted: size * (same.length - 1) });
          }
        }
      }

      done += 1;
      onProgress?.({ done, total: candidates.length });
    }
  } finally {
    hasher?.close();
    process.noAsar = hadNoAsar;
  }

  groups.sort((a, b) => b.wasted - a.wasted);
  return {
    groups,
    wasted: groups.reduce((a, b) => a + b.wasted, 0),
    cancelled: cancel.cancelled,
  };
}

/** Drives available to analyse. */
async function listDrives() {
  const out = [];
  for (let c = 67; c <= 90; c += 1) {
    const letter = String.fromCharCode(c);
    const root = `${letter}:\\`;
    try {
      await fsp.access(root);
      out.push(root);
    } catch { /* not present */ }
  }
  return out;
}

module.exports = { projectKind, fileStamp, analyze, prune, findNode, diffTrees, findDuplicates, listDrives, Cancel };
