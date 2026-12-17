'use strict';
// Scanners. Every function here is READ-ONLY: it measures, it never deletes.
// Each returns items shaped for the renderer's checklist.
//
//   id      stable key, used by the cleaner to dispatch
//   group   'docker' | 'windows' | 'vhdx'
//   risk    'safe' | 'review' | 'danger'   (drives the badge + default state)
//   size    bytes
//   detail  one short line of context

const fs = require('node:fs');
const {createHash}=require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const native=require('./native');
const {probe}=require('./windows-probes');
const {createReader}=require('./metadata');
const scannedFiles=require('./scanned-files');
const { run, docker, parseDockerSize, expand, bytes } = require('./util');

// ----------------------------------------------------------------- docker ---

async function dockerAvailable() {
  const r = await docker(['info', '--format', '{{.ServerVersion}}']);
  return Boolean(r && !r.failed && r.stdout.trim());
}

function cacheUsage(row) {
  const total=parseDockerSize(row.Size);
  const reclaimable=Math.min(total,parseDockerSize(row.Reclaimable));
  return {total,reclaimable};
}

async function scanDocker() {
  const items = [];
  const stats = { running: 0, total: 0, images: 0, volumes: 0, buildCache: 0 };

  if (!(await dockerAvailable())) return { items, stats, available: false };

  // Build cache — always safe: it is regenerated on the next build.
  const bc = await docker(['system', 'df', '--format', '{{json .}}']);
  if (bc && !bc.failed) {
    const rows=[];
    for(const line of bc.stdout.split('\n').filter(Boolean)){
      try{const row=JSON.parse(line);if(row?.Type) rows.push(row);}catch{/* malformed row */}
    }
    const usage=await native.once('docker',{rows:rows.map(row=>[row.Size,row.Reclaimable])});
    for(const [i,row] of rows.entries()){
      try {
        const pair=usage?.[i];
        const valid=Array.isArray(pair) && pair.length===2 && pair.every(n=>Number.isSafeInteger(n)&&n>=0) && pair[1]<=pair[0];
        const reclaim=valid?pair[1]:parseDockerSize(row.Reclaimable);
        const size=valid?pair[0]:parseDockerSize(row.Size);
        if (row.Type === 'Build Cache') {
          const cache=valid?{total:size,reclaimable:reclaim}:cacheUsage(row);
          stats.buildCache = cache.total;
          stats.buildCacheReclaimable = cache.reclaimable;
          if (cache.reclaimable > 0) {
            items.push({
              id: 'docker.buildcache',
              group: 'docker',
              nameKey: 'item.docker.buildcache',
              detailKey: 'item.docker.buildcache.d',
              detailVars: { n: row.TotalCount || 0, total:bytes(cache.total) },
              size:cache.reclaimable,
              risk: 'safe',
            });
          }
        } else if (row.Type === 'Images') {
          stats.images = size;
          if (reclaim > 0) {
            items.push({
              id: 'docker.images.unused',
              group: 'docker',
              nameKey: 'item.docker.images.unused',
              detailKey: 'item.docker.images.unused.d',
              detailVars: { total: row.TotalCount || 0, active: row.Active || 0 },
              size: reclaim,
              risk: 'review',
            });
          }
        } else if (row.Type === 'Local Volumes') {
          stats.volumes = size;
          if (reclaim > 0) {
            items.push({
              id: 'docker.volumes.orphan',
              group: 'docker',
              nameKey: 'item.docker.volumes.orphan',
              detailKey: 'item.docker.volumes.orphan.d',
              size: reclaim,
              risk: 'danger',
            });
          }
        } else if (row.Type === 'Containers' && reclaim > 0) {
          items.push({
            id: 'docker.containers.stopped',
            group: 'docker',
            nameKey: 'item.docker.containers.stopped',
            detailKey: 'item.docker.containers.stopped.d',
            size: reclaim,
            risk: 'review',
          });
        }
      } catch {
        /* skip malformed row */
      }
    }
  }

  const ps = await docker(['ps', '-q']);
  const psa = await docker(['ps', '-aq']);
  stats.running = ps && !ps.failed ? ps.stdout.split('\n').filter(Boolean).length : 0;
  stats.total = psa && !psa.failed ? psa.stdout.split('\n').filter(Boolean).length : 0;

  // Per-image rows. The aggregate "unused images" entry is all-or-nothing:
  // keeping one image you still want meant giving up the whole prune. When the
  // verbose listing is available, every unused image becomes its own row and
  // the aggregate is dropped; if it is not, the aggregate stays as before.
  const perImage = await unusedImages();
  if (perImage.length) {
    const at = items.findIndex((i) => i.id === 'docker.images.unused');
    if (at !== -1) items.splice(at, 1);
    items.push(...perImage);
  }

  return { items, stats, available: true };
}

/** One row per image no container references, sized by what deleting it alone
 *  would free (UniqueSize — layers shared with other images stay). */
async function unusedImages() {
  const r = await docker(['system', 'df', '-v', '--format', '{{json .}}'], { timeout: 90000 });
  if (!r || r.failed) return [];
  let j;
  try {
    j = JSON.parse(r.stdout.trim());
  } catch {
    return [];
  }
  const images = Array.isArray(j?.Images) ? j.Images : [];
  const out = [];
  for (const im of images) {
    if (Number(im.Containers) > 0) continue;
    const id = String(im.ID || '').replace(/^sha256:/, '').slice(0, 12);
    if (!id) continue;
    const unique = parseDockerSize(im.UniqueSize);
    if (unique <= 0) continue;
    const repo = im.Repository && im.Repository !== '<none>' ? im.Repository : '';
    const tag = im.Tag && im.Tag !== '<none>' ? `:${im.Tag}` : '';
    out.push({
      id: `docker.image:${id}`,
      group: 'docker',
      // Image names are data, not UI copy, so this row carries a literal name
      // and the catalogue only supplies the description.
      name: repo ? `${repo}${tag}` : null,
      nameKey: repo ? null : 'item.docker.image.dangling',
      nameVars: repo ? null : { id },
      detailKey: 'item.docker.image.d',
      detailVars: { id, created: im.CreatedSince || '', shared: im.SharedSize || '0B' },
      size: unique,
      imageId: id,
      risk: 'review',
    });
  }
  out.sort((a, b) => b.size - a.size);
  return out;
}

/**
 * What is inside a virtual disk. The VHDX item only knows the file size and
 * the used total; this asks the distro itself where the bytes are. Runs `du`
 * inside the distro, which starts it if it was stopped — so the caller gates
 * this behind an explicit click rather than running it on every scan.
 *
 * -x keeps du on one filesystem, so /mnt/c and friends are never counted.
 */
async function vhdxInside(distro, mount, { depth = 3, limit = 40 } = {}) {
  const r = await run(
    'wsl.exe',
    ['-d', distro, '-u', 'root', '--', 'du', '-x', '-k', '-d', String(depth), mount],
    { timeout: 180000 }
  );
  const text = (r.stdout || '').replace(/\0/g, '');
  const rows = [];
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!m) continue;
    const p = m[2];
    if (p === mount) continue;
    rows.push({ path: p, size: Number(m[1]) * 1024 });
  }
  if (!rows.length) return { ok: false, error: (r.stderr || r.stdout || '').replace(/\0/g, '').trim().slice(0, 300) };
  rows.sort((a, b) => b.size - a.size);
  return { ok: true, rows: rows.slice(0, limit), mount };
}

/** Containers that would NOT restart by themselves after a WSL shutdown. */
async function containersWithoutRestartPolicy() {
  if (!(await dockerAvailable())) return [];
  const ps = await docker(['ps', '--format', '{{.Names}}']);
  if (!ps || ps.failed) return [];
  const names = ps.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const n of names) {
    const r = await docker(['inspect', '--format', '{{.HostConfig.RestartPolicy.Name}}', n]);
    const p = r && !r.failed ? r.stdout.trim() : '';
    if (!p || p === 'no') out.push(n);
  }
  return out;
}

// ------------------------------------------------------------------- vhdx ---

/** Locate WSL/Docker VHDX files and measure the gap between the file on disk
 *  and the data actually inside it. That gap is what compaction reclaims. */
async function scanVhdx(batch) {
  const targets = [];
  const localApp = process.env.LOCALAPPDATA || '';

  const fixed = [
    [path.join(localApp, 'Docker', 'wsl', 'disk', 'docker_data.vhdx'), 'item.vhdx.dockerData'],
    [path.join(localApp, 'Docker', 'wsl', 'data', 'ext4.vhdx'), 'item.vhdx.dockerData'],
    [path.join(localApp, 'Docker', 'wsl', 'main', 'ext4.vhdx'), 'item.vhdx.dockerSystem'],
  ];
  for (const [p, nameKey] of fixed) {
    try {
      const st = await fsp.stat(p);
      if (st.isFile()) targets.push({ path: p, nameKey, size: st.size });
    } catch {
      /* not present */
    }
  }

  // Registered distros come from the registry — far faster than walking
  // %LOCALAPPDATA%\Packages, and it catches custom install locations.
  const distros = batch ? (await batch)?.distros : await probe('distros');
  for (const d of Array.isArray(distros) ? distros : []) {
    const base = String(d.base || '').replace(/^\\\\\?\\/, '');
    const p = path.join(base, 'ext4.vhdx');
    if (targets.some((t) => t.path.toLowerCase() === p.toLowerCase())) continue;
    try {
      const st = await fsp.stat(p);
      if (st.isFile()) {
        targets.push({ path: p, nameKey: 'item.vhdx.wsl', nameVars: { name: d.name }, size: st.size });
      }
    } catch {
      /* not present */
    }
  }

  // Ask each running distro how much of its disk is actually used. The
  // difference vs. the VHDX file size is the reclaimable hole.
  //
  // NOTE: docker-desktop ships BusyBox df, which rejects GNU's
  // --output=used. Use POSIX mode (-P -k) and read the "Used" column,
  // which both implementations agree on.
  const usedBytes = async (distro, mountPoint) => {
    const r = await run('wsl.exe', ['-d', distro, '-u', 'root', '--', 'df', '-P', '-k', mountPoint], {
      timeout: 30000,
    });
    const text = (r.stdout || '').replace(/\0/g, '');
    const lines = text.trim().split('\n').filter(Boolean);
    if (lines.length < 2) return null;
    // Filesystem 1024-blocks Used Available Capacity Mounted-on
    const cols = lines[lines.length - 1].trim().split(/\s+/);
    const used = Number(cols[2]);
    return Number.isFinite(used) ? used * 1024 : null;
  };

  const items = [];
  for (const t of targets) {
    let used = null;
    const isDockerData = /docker_data\.vhdx$/i.test(t.path);
    const distroName = t.nameVars?.name || null;

    // Where this disk is visible from inside WSL; vhdxInside() asks there.
    let inside = null;
    if (isDockerData) {
      inside = { distro: 'docker-desktop', mount: '/mnt/docker-desktop-disk' };
    } else if (distroName) {
      inside = { distro: distroName, mount: '/' };
    }
    if (inside) used = await usedBytes(inside.distro, inside.mount);

    const slack = used != null ? Math.max(0, t.size - used) : null;
    items.push({
      id: `vhdx:${t.path}`,
      group: 'vhdx',
      inside,
      nameKey: t.nameKey,
      nameVars: t.nameVars,
      detailKey: used != null ? 'item.vhdx.d' : 'item.vhdx.dUnknown',
      detailVars:
        used != null
          ? { file: `${(t.size / 1024 ** 3).toFixed(1)} GB`, used: `${(used / 1024 ** 3).toFixed(1)} GB` }
          : undefined,
      size: slack != null ? slack : 0,
      fileSize: t.size,
      usedSize: used,
      path: t.path,
      risk: 'safe',
      needsAdmin: true,
    });
  }
  return items;
}

// ---------------------------------------------------------------- windows ---

/** Sum a directory tree's size without following reparse points. Bounded so a
 *  pathological tree cannot stall the scan. */
async function dirSize(dir, { maxEntries = 60000, timeBudgetMs = 12000, records } = {}) {
  let total = 0;
  let count = 0;
  let files = 0;
  const started = Date.now();
  const stamp=createHash("sha256");
  const stack = [dir];
  const reader=createReader();
  let reason;
  const expired=()=>Date.now()-started>timeBudgetMs;
  try{
    walk: while(stack.length){
      if(expired()){reason='timeout';break;}
      const cur=stack.pop();
      let entries;
      try{
        if((await fsp.realpath(cur)).toLowerCase()!==path.resolve(cur).toLowerCase()){reason='protected';continue;}
        entries=await fsp.readdir(cur,{withFileTypes:true});
      }catch{reason='unavailable';continue;}
      for(let start=0;start<entries.length;start+=256){
        if(expired()){reason='timeout';break walk;}
        const block=entries.slice(start,start+Math.min(maxEntries-count,256));
        const paths=[];
        for(const e of block){
          count++;
          if(e.isSymbolicLink())continue;
          const full=path.join(cur,e.name);
          if(e.isDirectory())stack.push(full);
          else if(e.isFile())paths.push(full);
        }
        const rows=await reader.batch(paths);
        rows.forEach((st,i)=>{
          if(!st||st.blocked||!st.isFile()){reason=st?.blocked?'protected':'unavailable';return;}
          if(st.nlink!==1n || !st.ino) return;
          const key=scannedFiles.fingerprint(st);
          stamp.update(JSON.stringify([paths[i],key]));
          records?.push([paths[i],key]);total+=Number(st.size);files++;
        });
        if(count>=maxEntries && (start+block.length<entries.length||stack.length)){reason='limit';break walk;}
      }
    }
  }catch{reason='unavailable';}finally{reader.close();}
  if(!reason && expired()) reason='timeout';
  return {size:total,files,stamp:stamp.digest('hex'),partial:!!reason,reason};
}

const WIN_TARGETS = [
  { id: 'win.temp.user', dir: '%LOCALAPPDATA%\\Temp', risk: 'safe' },
  { id: 'win.temp.system', dir: '%SystemRoot%\\Temp', risk: 'safe' },
  { id: 'win.update', dir: '%SystemRoot%\\SoftwareDistribution\\Download', risk: 'safe', needsAdmin: true },
  { id: 'win.delivery', dir: '%SystemRoot%\\SoftwareDistribution\\DeliveryOptimization', risk: 'safe', needsAdmin: true },
  {
    id: 'win.thumbs',
    dir: '%LOCALAPPDATA%\\Microsoft\\Windows\\Explorer',
    risk: 'safe',
    filter: /^(thumbcache|iconcache).*\.db$/i,
  },
  { id: 'win.crashdump', dir: '%LOCALAPPDATA%\\CrashDumps', risk: 'safe' },
  { id: 'win.werreports', dir: '%PROGRAMDATA%\\Microsoft\\Windows\\WER', risk: 'safe' },
  { id: 'win.prefetch', dir: '%SystemRoot%\\Prefetch', risk: 'review', needsAdmin: true },
  { id: 'win.recyclebin', special: 'recyclebin', risk: 'review' },
  {
    id: 'browser.chrome',
    dir: '%LOCALAPPDATA%\\Google\\Chrome\\User Data\\Default\\Cache',
    risk: 'safe',
    detailKey: 'item.browser.d',
  },
  {
    id: 'browser.edge',
    dir: '%LOCALAPPDATA%\\Microsoft\\Edge\\User Data\\Default\\Cache',
    risk: 'safe',
    detailKey: 'item.browser.d',
  },
  { id: 'win.windowsold', dir: '%SystemDrive%\\Windows.old', risk: 'danger', needsAdmin: true },
  { id: 'win.hiberfil', special: 'hiberfil', risk: 'danger', needsAdmin: true },
  // GPU shader caches: compiled on first use, recompiled on demand. Several
  // GB on a machine that plays games or runs Electron apps.
  {
    id: 'win.shadercache',
    dirs: ['%LOCALAPPDATA%\\NVIDIA\\DXCache', '%LOCALAPPDATA%\\NVIDIA\\GLCache', '%LOCALAPPDATA%\\D3DSCache',
           '%LOCALAPPDATA%\\AMD\\DxCache', '%LOCALAPPDATA%\\AMD\\GLCache'],
    risk: 'safe',
  },

  // ---- developer tool caches ------------------------------------------------
  // The people who install Docker Desktop also have npm, pip and friends, and
  // their caches grow for years because nothing ever asks. Two tiers:
  //   safe   pure download/HTTP caches — the next install refetches
  //   review package stores a project resolves against — builds work again
  //          after a reinstall, but not offline, so worth a look first
  { id: 'dev.npm', dir: '%LOCALAPPDATA%\\npm-cache', risk: 'safe', group: 'dev' },
  { id: 'dev.yarn', dir: '%LOCALAPPDATA%\\Yarn\\Cache', risk: 'safe', group: 'dev' },
  { id: 'dev.pnpm', dir: '%LOCALAPPDATA%\\pnpm\\store', risk: 'review', group: 'dev' },
  { id: 'dev.pip', dir: '%LOCALAPPDATA%\\pip\\cache', risk: 'safe', group: 'dev' },
  { id: 'dev.uv', dir: '%LOCALAPPDATA%\\uv\\cache', risk: 'safe', group: 'dev' },
  { id: 'dev.nuget.http', dir: '%LOCALAPPDATA%\\NuGet\\v3-cache', risk: 'safe', group: 'dev' },
  { id: 'dev.nuget.packages', dir: '%USERPROFILE%\\.nuget\\packages', risk: 'review', group: 'dev' },
  { id: 'dev.gradle', dir: '%USERPROFILE%\\.gradle\\caches', risk: 'review', group: 'dev' },
  { id: 'dev.maven', dir: '%USERPROFILE%\\.m2\\repository', risk: 'review', group: 'dev' },
  { id: 'dev.cargo', dir: '%USERPROFILE%\\.cargo\\registry', risk: 'review', group: 'dev' },
  { id: 'dev.go.build', dir: '%LOCALAPPDATA%\\go-build', risk: 'safe', group: 'dev' },
  { id: 'dev.go.mod', dir: '%USERPROFILE%\\go\\pkg\\mod', risk: 'review', group: 'dev' },
  {
    id: 'dev.vscode',
    dirs: ['%APPDATA%\\Code\\Cache', '%APPDATA%\\Code\\CachedData', '%APPDATA%\\Code\\CachedExtensionVSIXs',
           '%APPDATA%\\Code\\Code Cache'],
    risk: 'safe',
    group: 'dev',
  },
];

/** Run `fn` over `list` with at most `limit` in flight; results keep order. */
async function pool(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next;
      next += 1;
      out[i] = await fn(list[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

// A tray sample holds only counts and sizes. It cannot become a cleanup plan.
async function sampleWindows(targets=WIN_TARGETS){
  const roots=new Set();
  for(const t of targets){
    if(t.special || t.filter) continue;
    for(const d of (t.dirs || (t.dir?[t.dir]:[])).map(expand)) if(fs.existsSync(d)) roots.add(d);
  }
  const rows=await require('./storage-watch').sample([...roots],false,60000);
  return new Map((rows||[]).map(row=>[row.path,row]));
}
async function scanWindows(batch,background=false) {
  // Targets are independent, so measure several at once. Serially, the
  // developer caches alone (pip, uv, gradle: tens of thousands of small files
  // each) pushed the scan from ~5 s to ~14 s; readdir on an SSD parallelises
  // well, and a pool keeps a pathological directory from starving the rest.
  const samples=background?await sampleWindows():null;
  const results = await pool(WIN_TARGETS, 6, t=>measureTarget(t,{batch,samples}));
  return results.filter(Boolean);
}

/** Measure one target; null when it is absent, empty or unreadable. */
async function measureTarget(t,options={}) {
  const records=!options.samples && scannedFiles.supported(t)?[]:null;
  const budget={...options,records};
  const sizeOf=dir=>options.samples?.get(dir) || dirSize(dir,budget);
  const finish=item=>scannedFiles.remember(item,records);
  try {
    if (t.special === 'recyclebin') {
      const j = options.batch ? (await options.batch)?.[t.special] : await probe(t.special);
      if (j && Number(j.size) > 0) {
        return {
          ...baseItem(t),
          size: Number(j.size),
          detailKey: 'item.win.recyclebin.dn',
          detailVars: { n: j.count },
        };
      }
      return null;
    }

    if (t.special === 'hiberfil') {
      // hiberfil.sys is invisible to the .NET file APIs without elevation,
      // even though it plainly exists. Read the size from the registry-backed
      // power configuration instead: when hibernation is on, Windows sizes
      // the file as a fraction of physical RAM.
      const j = options.batch ? (await options.batch)?.[t.special] : await probe(t.special);
      if (j && Number(j.on) === 1 && Number(j.ram) > 0) {
        const pct = Number(j.pct) > 0 ? Number(j.pct) : 40; // Windows default
        return {
          ...baseItem(t),
          size: Math.round((Number(j.ram) * pct) / 100),
          path: `${process.env.SystemDrive || 'C:'}\\hiberfil.sys`,
          detailKey: 'item.win.hiberfil.dPct',
          detailVars: { pct },
        };
      }
      return null;
    }

    // Several directories that are one thing to the user (an app's three
    // cache folders) are measured together and reported as one row.
    if (t.dirs) {
      let size = 0;
      let files = 0;
      let partial = false;
      const present = [], stamps=[];
      let partialReason;
      for (const d of t.dirs.map(expand)) {
        if (!d || !fs.existsSync(d)) continue;
        const r = await sizeOf(d);
        size += r.size;
        stamps.push(r.stamp);
        files += r.files;
        partial = partial || r.partial;
        partialReason??=r.reason;
        present.push(d);
      }
      return size > 0 ? finish({ ...baseItem(t), size, path: present[0], paths: present, files, stamp:stamps.join(), partial,partialReason }) : null;
    }

    const dir = expand(t.dir);
    if (!dir || !fs.existsSync(dir)) return null;

    if (t.filter) {
      const signature=createHash("sha256");
      let size = 0;
      let files = 0;
      for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
        if (!e.isFile() || !t.filter.test(e.name)) continue;
        try {
          const full=path.join(dir,e.name);
          const stat=await fsp.lstat(full,{bigint:true});
          if(!stat.isFile() || stat.nlink!==1n || !stat.ino) continue;
          const key=scannedFiles.fingerprint(stat);
          signature.update(JSON.stringify([e.name,key]));
          records?.push([full,key]);
          size+=Number(stat.size);
          files += 1;
        } catch {
          /* locked */
        }
      }
      return size > 0 ? finish({ ...baseItem(t), size, path: dir, files, stamp:signature.digest("hex") }) : null;
    }

    const {size,files,partial,stamp,reason:partialReason}=await sizeOf(dir);
    // `partial` means the walk hit its budget, so the number is a floor.
    // The renderer appends the estimate note to the normal description.
    return size > 0 ? finish({ ...baseItem(t), size, path: dir, files, partial, stamp,partialReason }) : null;
  } catch {
    return null; // a target we cannot read is simply not offered
  }
}

function baseItem(t) {
  return {
    id: t.id,
    group: t.group || 'windows',
    nameKey: `item.${t.id}`,
    detailKey: t.detailKey || `item.${t.id}.d`,
    risk: t.risk,
    needsAdmin: Boolean(t.needsAdmin),
    size: 0,
  };
}

// ------------------------------------------------------------------ drive ---

async function scanDrive(driveLetter,batch) {
  const letter = (driveLetter || (process.env.SystemDrive || 'C:')).replace(':', '');
  const j = batch ? (await batch)?.drive : await probe('drive',letter);
  if (!j) return null;
  return {
    letter: `${letter}:`,
    free: Number(j.free) || 0,
    total: Number(j.total) || 0,
    label: j.label || '',
  };
}

async function scanAll(onStage=()=>{},background=false) {
  const measure=async (stage,scan)=>{
    const result=await scan();
    onStage(stage);
    return result;
  };
  const batch=probe();
  const [drive, dockerRes, vhdx, windows] = await Promise.all([
    measure('drive',()=>scanDrive(null,batch)),
    measure('docker',scanDocker),
    measure('vhdx',()=>scanVhdx(batch)),
    measure('windows',()=>scanWindows(batch,background)),
  ]);
  const items = [...dockerRes.items, ...vhdx, ...windows].filter((i) => i.size > 0);
  return {
    when: Date.now(),summaryOnly:background,
    drive,
    docker: { available: dockerRes.available, stats: dockerRes.stats },
    items,
    totals: {
      reclaimable: items.reduce((a, b) => a + b.size, 0),
      safe: items.filter((i) => i.risk === 'safe').reduce((a, b) => a + b.size, 0),
    },
  };
}

module.exports = {
  sampleWindows, measureTarget, scanAll, scanDrive, scanDocker, scanVhdx, scanWindows, vhdxInside, cacheUsage,
  containersWithoutRestartPolicy, dockerAvailable, WIN_TARGETS,
};
