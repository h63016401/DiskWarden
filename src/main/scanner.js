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
              name: 'Docker 建置快取',
              detail: `${row.TotalCount || 0} 筆 · 下次建置會自動重建`,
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
              name: '未使用的映像',
              detail: `${row.TotalCount || 0} 個映像中，${row.Active || 0} 個使用中`,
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
              name: '孤兒 Volume',
              detail: '可能含資料庫內容，刪除後無法復原',
              size: reclaim,
              risk: 'danger',
            });
          }
        } else if (row.Type === 'Containers' && reclaim > 0) {
          items.push({
            id: 'docker.containers.stopped',
            group: 'docker',
            name: '已停止的容器',
            detail: '僅移除容器層，映像與 Volume 保留',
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
    [path.join(localApp, 'Docker', 'wsl', 'disk', 'docker_data.vhdx'), 'Docker Desktop 資料磁碟'],
    [path.join(localApp, 'Docker', 'wsl', 'data', 'ext4.vhdx'), 'Docker Desktop 資料磁碟'],
    [path.join(localApp, 'Docker', 'wsl', 'main', 'ext4.vhdx'), 'Docker Desktop 系統磁碟'],
  ];
  for (const [p, label] of fixed) {
    try {
      const st = await fsp.stat(p);
      if (st.isFile()) targets.push({ path: p, label, size: st.size });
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
      if (st.isFile()) targets.push({ path: p, label: `WSL: ${d.name}`, size: st.size });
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
    const distroMatch = t.label.startsWith('WSL: ') ? t.label.slice(5) : null;

    if (isDockerData) {
      used = await usedBytes('docker-desktop', '/mnt/docker-desktop-disk');
    } else if (distroMatch) {
      used = await usedBytes(distroMatch, '/');
    }

    const slack = used != null ? Math.max(0, t.size - used) : null;
    items.push({
      id: `vhdx:${t.path}`,
      group: 'vhdx',
      name: t.label,
      detail:
        used != null
          ? `檔案 ${(t.size / 1024 ** 3).toFixed(1)} GB · 實際使用 ${(used / 1024 ** 3).toFixed(1)} GB`
          : '需關閉 Docker/WSL 後壓縮',
      size: slack != null ? slack : 0,
      fileSize: t.size,
      usedSize: used,
      path: t.path,
      risk: 'safe',
      needsAdmin: true,
      note: '壓縮不刪除任何資料，但需要短暫關閉 Docker 與 WSL',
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
  {
    id: 'win.temp.user',
    name: '使用者暫存檔',
    dir: '%LOCALAPPDATA%\\Temp',
    detail: '應用程式暫存，重開機後多半不再需要',
    risk: 'safe',
  },
  {
    id: 'win.temp.system',
    name: 'Windows 系統暫存檔',
    dir: '%SystemRoot%\\Temp',
    detail: '系統層級暫存目錄',
    risk: 'safe',
  },
  {
    id: 'win.update',
    name: 'Windows Update 快取',
    dir: '%SystemRoot%\\SoftwareDistribution\\Download',
    detail: '已安裝更新的下載檔，可安全刪除',
    risk: 'safe',
    needsAdmin: true,
  },
  {
    id: 'win.delivery',
    name: '傳遞最佳化快取',
    dir: '%SystemRoot%\\SoftwareDistribution\\DeliveryOptimization',
    detail: '更新 P2P 分享快取',
    risk: 'safe',
    needsAdmin: true,
  },
  {
    id: 'win.thumbs',
    name: '縮圖快取',
    dir: '%LOCALAPPDATA%\\Microsoft\\Windows\\Explorer',
    detail: '檔案總管縮圖，下次瀏覽會自動重建',
    risk: 'safe',
    filter: /^(thumbcache|iconcache).*\.db$/i,
  },
  {
    id: 'win.crashdump',
    name: '錯誤傾印與當機報告',
    dir: '%LOCALAPPDATA%\\CrashDumps',
    detail: '程式當機時產生的記憶體傾印',
    risk: 'safe',
  },
  {
    id: 'win.werreports',
    name: 'Windows 錯誤回報',
    dir: '%PROGRAMDATA%\\Microsoft\\Windows\\WER',
    detail: '待送出與已封存的錯誤報告',
    risk: 'safe',
  },
  {
    id: 'win.prefetch',
    name: 'Prefetch 快取',
    dir: '%SystemRoot%\\Prefetch',
    detail: '開機加速資料，刪除後前幾次啟動會略慢',
    risk: 'review',
    needsAdmin: true,
  },
  {
    id: 'win.recyclebin',
    name: '資源回收筒',
    special: 'recyclebin',
    detail: '清空後檔案無法再還原',
    risk: 'review',
  },
  {
    id: 'browser.chrome',
    name: 'Chrome 快取',
    dir: '%LOCALAPPDATA%\\Google\\Chrome\\User Data\\Default\\Cache',
    detail: '不影響書籤、密碼與登入狀態',
    risk: 'safe',
  },
  {
    id: 'browser.edge',
    name: 'Edge 快取',
    dir: '%LOCALAPPDATA%\\Microsoft\\Edge\\User Data\\Default\\Cache',
    detail: '不影響書籤、密碼與登入狀態',
    risk: 'safe',
  },
  {
    id: 'win.windowsold',
    name: '舊版 Windows 安裝檔 (Windows.old)',
    dir: '%SystemDrive%\\Windows.old',
    detail: '刪除後無法退回前一個 Windows 版本',
    risk: 'danger',
    needsAdmin: true,
  },
  {
    id: 'win.hiberfil',
    name: '休眠檔 hiberfil.sys',
    special: 'hiberfil',
    detail: '停用休眠才能移除，會失去快速啟動',
    risk: 'danger',
    needsAdmin: true,
  },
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
            detail: `${j.count} 個項目 · ${t.detail}`,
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
            detail: `${t.detail}（約為實體記憶體的 ${pct}%，需提權才能精確量測）`,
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
        items.push({
          ...baseItem(t),
          size,
          path: dir,
          files,
          detail: partial ? `${t.detail}（大型目錄，數值為估算）` : t.detail,
        });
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
    group: t.id.startsWith('browser.') ? 'windows' : 'windows',
    name: t.name,
    detail: t.detail,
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
