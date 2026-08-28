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
const fsp = require('node:fs/promises');
const path = require('node:path');
const { run, psJson, docker, parseDockerSize, expand } = require('./util');

// ----------------------------------------------------------------- docker ---

async function dockerAvailable() {
  const r = await docker(['info', '--format', '{{.ServerVersion}}']);
  return Boolean(r && !r.failed && r.stdout.trim());
}

/** docker system df -v, parsed into precise numbers. */
async function scanDocker() {
  const items = [];
  const stats = { running: 0, total: 0, images: 0, volumes: 0, buildCache: 0 };

  if (!(await dockerAvailable())) return { items, stats, available: false };

  // Build cache — always safe: it is regenerated on the next build.
  const bc = await docker(['system', 'df', '--format', '{{json .}}']);
  if (bc && !bc.failed) {
    for (const line of bc.stdout.split('\n').filter(Boolean)) {
      try {
        const row = JSON.parse(line);
        const reclaim = parseDockerSize(String(row.Reclaimable || '').split(' ')[0]);
        const size = parseDockerSize(row.Size);
        if (row.Type === 'Build Cache') {
          stats.buildCache = size;
          if (size > 0) {
            items.push({
              id: 'docker.buildcache',
              group: 'docker',
              nameKey: 'item.docker.buildcache',
              detailKey: 'item.docker.buildcache.d',
              detailVars: { n: row.TotalCount || 0 },
              size,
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

  return { items, stats, available: true };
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
async function scanVhdx() {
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
  const distros = await psJson(
    'Get-ChildItem "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss" |' +
      ' ForEach-Object { $p = Get-ItemProperty $_.PSPath;' +
      ' if ($p.BasePath -and $p.DistributionName) {' +
      ' [pscustomobject]@{ name=$p.DistributionName; base=$p.BasePath } } } |' +
      ' ConvertTo-Json -Compress -AsArray'
  );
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

    if (isDockerData) {
      used = await usedBytes('docker-desktop', '/mnt/docker-desktop-disk');
    } else if (distroName) {
      used = await usedBytes(distroName, '/');
    }

    const slack = used != null ? Math.max(0, t.size - used) : null;
    items.push({
      id: `vhdx:${t.path}`,
      group: 'vhdx',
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
async function dirSize(dir, { maxEntries = 60000, timeBudgetMs = 12000 } = {}) {
  let total = 0;
  let count = 0;
  let files = 0;
  const started = Date.now();
  const stack = [dir];
  while (stack.length) {
    if (count > maxEntries || Date.now() - started > timeBudgetMs) break;
    const cur = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      count += 1;
      if (count > maxEntries) break;
      const full = path.join(cur, e.name);
      try {
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) stack.push(full);
        else if (e.isFile()) {
          const st = await fsp.lstat(full);
          total += st.size;
          files += 1;
        }
      } catch {
        /* locked or vanished */
      }
    }
  }
  return { size: total, files, partial: count > maxEntries || Date.now() - started > timeBudgetMs };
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
];

async function scanWindows() {
  const items = [];

  for (const t of WIN_TARGETS) {
    try {
      if (t.special === 'recyclebin') {
        const j = await psJson(
          '$s=(New-Object -ComObject Shell.Application).NameSpace(10);' +
            '$b=0;$c=0; if ($s) { foreach ($i in $s.Items()) { $b += $i.Size; $c++ } };' +
            '[pscustomobject]@{size=$b;count=$c} | ConvertTo-Json -Compress',
          { timeout: 45000 }
        );
        if (j && Number(j.size) > 0) {
          items.push({
            ...baseItem(t),
            size: Number(j.size),
            detailKey: 'item.win.recyclebin.dn',
            detailVars: { n: j.count },
          });
        }
        continue;
      }

      if (t.special === 'hiberfil') {
        // hiberfil.sys is invisible to the .NET file APIs without elevation,
        // even though it plainly exists. Read the size from the registry-backed
        // power configuration instead: when hibernation is on, Windows sizes
        // the file as a fraction of physical RAM.
        const j = await psJson(
          '$on = (Get-ItemProperty "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power"' +
            ' -Name HibernateEnabled -EA SilentlyContinue).HibernateEnabled;' +
            '$ram = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory;' +
            '$pct = (Get-ItemProperty "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power"' +
            ' -Name HiberFileSizePercent -EA SilentlyContinue).HiberFileSizePercent;' +
            '[pscustomobject]@{on=[int]$on;ram=[int64]$ram;pct=[int]$pct} | ConvertTo-Json -Compress',
          { timeout: 20000 }
        );
        if (j && Number(j.on) === 1 && Number(j.ram) > 0) {
          const pct = Number(j.pct) > 0 ? Number(j.pct) : 40; // Windows default
          items.push({
            ...baseItem(t),
            size: Math.round((Number(j.ram) * pct) / 100),
            path: `${process.env.SystemDrive || 'C:'}\\hiberfil.sys`,
            detailKey: 'item.win.hiberfil.dPct',
            detailVars: { pct },
          });
        }
        continue;
      }

      const dir = expand(t.dir);
      if (!dir || !fs.existsSync(dir)) continue;

      if (t.filter) {
        let size = 0;
        let files = 0;
        for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
          if (!e.isFile() || !t.filter.test(e.name)) continue;
          try {
            size += (await fsp.lstat(path.join(dir, e.name))).size;
            files += 1;
          } catch {
            /* locked */
          }
        }
        if (size > 0) items.push({ ...baseItem(t), size, path: dir, files });
        continue;
      }

      const { size, files, partial } = await dirSize(dir);
      if (size > 0) {
        // `partial` means the walk hit its budget, so the number is a floor.
        // The renderer appends the estimate note to the normal description.
        items.push({ ...baseItem(t), size, path: dir, files, partial });
      }
    } catch {
      /* a target we cannot read is simply not offered */
    }
  }
  return items;
}

function baseItem(t) {
  return {
    id: t.id,
    group: 'windows',
    nameKey: `item.${t.id}`,
    detailKey: t.detailKey || `item.${t.id}.d`,
    risk: t.risk,
    needsAdmin: Boolean(t.needsAdmin),
    size: 0,
  };
}

// ------------------------------------------------------------------ drive ---

async function scanDrive(driveLetter) {
  const letter = (driveLetter || (process.env.SystemDrive || 'C:')).replace(':', '');
  const j = await psJson(
    `$v=Get-Volume -DriveLetter ${letter};` +
      '[pscustomobject]@{free=[int64]$v.SizeRemaining;total=[int64]$v.Size;label=$v.FileSystemLabel}' +
      ' | ConvertTo-Json -Compress'
  );
  if (!j) return null;
  return {
    letter: `${letter}:`,
    free: Number(j.free) || 0,
    total: Number(j.total) || 0,
    label: j.label || '',
  };
}

async function scanAll() {
  const [drive, dockerRes, vhdx, windows] = await Promise.all([
    scanDrive(),
    scanDocker(),
    scanVhdx(),
    scanWindows(),
  ]);
  const items = [...dockerRes.items, ...vhdx, ...windows].filter((i) => i.size > 0);
  return {
    when: Date.now(),
    drive,
    docker: { available: dockerRes.available, stats: dockerRes.stats },
    items,
    totals: {
      reclaimable: items.reduce((a, b) => a + b.size, 0),
      safe: items.filter((i) => i.risk === 'safe').reduce((a, b) => a + b.size, 0),
    },
  };
}

module.exports = { scanAll, scanDrive, scanDocker, scanVhdx, scanWindows, containersWithoutRestartPolicy, dockerAvailable, WIN_TARGETS };
