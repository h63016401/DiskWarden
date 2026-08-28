'use strict';
// The only module that deletes anything. Every action is dispatched by a
// known id — there is no generic "delete this path" entry point, so the
// renderer cannot be tricked into removing something arbitrary.
//
// Hard guarantees:
//   * Running containers are never stopped by a cleanup action.
//   * Named volumes are only ever touched by 'docker.volumes.orphan',
//     which is risk:danger and requires explicit confirmation in the UI.
//   * VHDX compaction moves no data: it only returns the file's empty
//     space to Windows.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { run, psJson, docker, bytes, expand } = require('./util');

/** Delete a directory's contents, keeping the directory itself.
 *  Locked files are skipped, which is normal for live caches. */
async function emptyDir(dir, { filter = null } = {}) {
  let freed = 0;
  let removed = 0;
  let skipped = 0;
  if (!dir || !fs.existsSync(dir)) return { freed, removed, skipped };

  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return { freed, removed, skipped };
  }

  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (filter && !filter.test(e.name)) continue;
    try {
      const st = await fsp.lstat(full);
      if (e.isDirectory() && !e.isSymbolicLink()) {
        const sub = await dirBytes(full);
        await fsp.rm(full, { recursive: true, force: true });
        freed += sub;
        removed += 1;
      } else {
        await fsp.rm(full, { force: true });
        freed += st.size;
        removed += 1;
      }
    } catch {
      skipped += 1; // in use — expected for active caches
    }
  }
  return { freed, removed, skipped };
}

async function dirBytes(dir) {
  let total = 0;
  const stack = [dir];
  let guard = 0;
  while (stack.length && guard < 200000) {
    const cur = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      guard += 1;
      const full = path.join(cur, e.name);
      try {
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) stack.push(full);
        else total += (await fsp.lstat(full)).size;
      } catch {
        /* ignore */
      }
    }
  }
  return total;
}

// Maps a scanner item id to the exact directory it is allowed to clear.
const DIR_ACTIONS = {
  'win.temp.user': { dir: '%LOCALAPPDATA%\\Temp' },
  'win.temp.system': { dir: '%SystemRoot%\\Temp' },
  'win.update': { dir: '%SystemRoot%\\SoftwareDistribution\\Download', admin: true },
  'win.delivery': { dir: '%SystemRoot%\\SoftwareDistribution\\DeliveryOptimization', admin: true },
  'win.thumbs': { dir: '%LOCALAPPDATA%\\Microsoft\\Windows\\Explorer', filter: /^(thumbcache|iconcache).*\.db$/i },
  'win.crashdump': { dir: '%LOCALAPPDATA%\\CrashDumps' },
  'win.werreports': { dir: '%PROGRAMDATA%\\Microsoft\\Windows\\WER' },
  'win.prefetch': { dir: '%SystemRoot%\\Prefetch', admin: true },
  'browser.chrome': { dir: '%LOCALAPPDATA%\\Google\\Chrome\\User Data\\Default\\Cache' },
  'browser.edge': { dir: '%LOCALAPPDATA%\\Microsoft\\Edge\\User Data\\Default\\Cache' },
};

/**
 * Execute one cleanup item.
 * @param {object} item  the scanner item (needs at least .id)
 * @param {function} log emits progress strings to the renderer
 * @returns {{freed:number, note:string, ok:boolean}}
 */
async function runItem(item, log) {
  const id = item.id;

  // ---- Docker -------------------------------------------------------------
  if (id === 'docker.buildcache') {
    log('清理 Docker 建置快取…');
    const r = await docker(['builder', 'prune', '-a', '-f'], { timeout: 900000 });
    return { ok: Boolean(r && !r.failed), freed: reclaimedFrom(r), note: 'docker builder prune -a' };
  }

  if (id === 'docker.images.unused') {
    log('移除未使用的映像（容器與 Volume 不受影響）…');
    const r = await docker(['image', 'prune', '-a', '-f'], { timeout: 900000 });
    return { ok: Boolean(r && !r.failed), freed: reclaimedFrom(r), note: 'docker image prune -a' };
  }

  if (id === 'docker.containers.stopped') {
    log('移除已停止的容器…');
    const r = await docker(['container', 'prune', '-f'], { timeout: 300000 });
    return { ok: Boolean(r && !r.failed), freed: reclaimedFrom(r), note: 'docker container prune' };
  }

  if (id === 'docker.volumes.orphan') {
    log('移除孤兒 Volume…');
    const r = await docker(['volume', 'prune', '-a', '-f'], { timeout: 600000 });
    return { ok: Boolean(r && !r.failed), freed: reclaimedFrom(r), note: 'docker volume prune -a' };
  }

  // ---- Windows directories ------------------------------------------------
  if (DIR_ACTIONS[id]) {
    const spec = DIR_ACTIONS[id];
    const dir = expand(spec.dir);
    log(`清理 ${dir}…`);
    const { freed, removed, skipped } = await emptyDir(dir, { filter: spec.filter || null });
    return {
      ok: true,
      freed,
      note: `移除 ${removed} 項${skipped ? `，${skipped} 項使用中已略過` : ''}`,
    };
  }

  // ---- Recycle bin --------------------------------------------------------
  if (id === 'win.recyclebin') {
    log('清空資源回收筒…');
    const before = item.size || 0;
    const r = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Clear-RecycleBin -Force -ErrorAction SilentlyContinue'],
      { timeout: 300000 }
    );
    return { ok: !r.failed, freed: before, note: '已清空資源回收筒' };
  }

  // ---- Elevated-only actions ---------------------------------------------
  if (id === 'win.windowsold') {
    return { ok: false, freed: 0, note: '需要提權，請使用「以系統管理員身分清理」', needsAdmin: true };
  }
  if (id === 'win.hiberfil') {
    return { ok: false, freed: 0, note: '需要提權停用休眠 (powercfg /h off)', needsAdmin: true };
  }
  if (id.startsWith('vhdx:')) {
    return { ok: false, freed: 0, note: '需要提權壓縮，請使用「壓縮虛擬磁碟」', needsAdmin: true };
  }

  return { ok: false, freed: 0, note: `未知的項目：${id}` };
}

function reclaimedFrom(r) {
  if (!r || r.failed) return 0;
  const m = (r.stdout || '').match(/Total reclaimed space:\s*([\d.]+\s*[KMGTP]?i?B)/i);
  if (!m) return 0;
  const s = m[1].trim().match(/^([\d.]+)\s*([KMGTP]?i?B)$/i);
  if (!s) return 0;
  const mult = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
  return Math.round(parseFloat(s[1]) * (mult[s[2].toUpperCase().replace('I', '')] || 1));
}

/** Run a batch, reporting progress per item. */
async function runBatch(items, onProgress) {
  const results = [];
  let done = 0;
  for (const it of items) {
    onProgress?.({ phase: 'item', name: it.name, done, total: items.length, message: `處理中：${it.name}` });
    let res;
    try {
      res = await runItem(it, (msg) =>
        onProgress?.({ phase: 'log', name: it.name, done, total: items.length, message: msg })
      );
    } catch (e) {
      res = { ok: false, freed: 0, note: e.message };
    }
    done += 1;
    results.push({ id: it.id, name: it.name, ...res });
    onProgress?.({
      phase: 'done-item',
      name: it.name,
      done,
      total: items.length,
      message: res.ok ? `${it.name} → 釋出 ${bytes(res.freed)}` : `${it.name} → ${res.note}`,
    });
  }
  return {
    results,
    freed: results.reduce((a, b) => a + (b.freed || 0), 0),
    failed: results.filter((r) => !r.ok),
  };
}

/**
 * Compact VHDX files. This is the elevated half of the job: it stops Docker,
 * shuts WSL down, compacts, then restarts Docker. Runs as one elevated
 * PowerShell process so the user sees a single UAC prompt.
 */
function buildCompactScript(vhdxPaths, { restartDocker = true } = {}) {
  const list = vhdxPaths.map((p) => `'${p.replace(/'/g, "''")}'`).join(',');
  return `
$ErrorActionPreference = 'Continue'
$out = [System.Collections.Generic.List[object]]::new()
$paths = @(${list})

foreach ($n in 'Docker Desktop','com.docker.backend','com.docker.build','dockerd','vpnkit','vpnkit-bridge') {
  Get-Process -Name $n -EA SilentlyContinue | ForEach-Object { Stop-Process -Id $_.Id -Force -EA SilentlyContinue }
}
Start-Sleep -Seconds 3
wsl.exe --shutdown | Out-Null

# Confirm the VM really stopped: a live VM holds the VHDX open and makes
# compaction silently do nothing.
$sw = [Diagnostics.Stopwatch]::StartNew()
while ($sw.Elapsed.TotalSeconds -lt 60) {
  Start-Sleep -Seconds 2
  $prev = [Console]::OutputEncoding
  try { [Console]::OutputEncoding = [System.Text.Encoding]::Unicode } catch {}
  $running = @(wsl.exe --list --running --quiet 2>$null | ForEach-Object { ($_ -replace "\`0",'').Trim() } | Where-Object { $_ })
  try { [Console]::OutputEncoding = $prev } catch {}
  if ($running.Count -eq 0) { break }
}
Start-Sleep -Seconds 3

foreach ($p in $paths) {
  if (-not (Test-Path -LiteralPath $p)) { continue }
  $before = (Get-Item -LiteralPath $p).Length
  $engine = 'none'; $err = $null
  if (Get-Command Optimize-VHD -EA SilentlyContinue) {
    try { Optimize-VHD -Path $p -Mode Full -EA Stop; $engine = 'Optimize-VHD' }
    catch { $err = $_.Exception.Message }
  }
  if ($engine -eq 'none') {
    $tmp = Join-Path $env:TEMP ('dw_' + [guid]::NewGuid().ToString('N') + '.txt')
    $script = "select vdisk file=\`"$p\`"\`r\`nattach vdisk readonly\`r\`ncompact vdisk\`r\`ndetach vdisk\`r\`nexit"
    [System.IO.File]::WriteAllText($tmp, $script, [System.Text.Encoding]::ASCII)
    try { diskpart.exe /s $tmp | Out-Null; $engine = 'DiskPart'; $err = $null }
    catch { $err = $_.Exception.Message }
    finally { Remove-Item -LiteralPath $tmp -Force -EA SilentlyContinue }
  }
  $after = (Get-Item -LiteralPath $p).Length
  # Compare explicitly: [Math]::Max(0,$x) infers Int32 and overflows past 2 GB.
  $saved = if (($before - $after) -gt 0) { [long]($before - $after) } else { [long]0 }
  $out.Add([pscustomobject]@{ path=$p; before=[long]$before; after=[long]$after; saved=$saved; engine=$engine; error=$err })
}

${restartDocker ? `
$exe = $null
try { $ip = Get-ItemPropertyValue 'HKLM:\\SOFTWARE\\Docker Inc.\\Docker\\1.0' 'InstallPath' -EA SilentlyContinue
      if ($ip) { $exe = Join-Path $ip 'Docker Desktop.exe' } } catch {}
if (-not $exe -or -not (Test-Path $exe)) { $exe = Join-Path $env:ProgramFiles 'Docker\\Docker\\Docker Desktop.exe' }
if (Test-Path $exe) { Start-Process $exe | Out-Null }
` : ''}

$out | ConvertTo-Json -Compress -AsArray
`.trim();
}

/** Run an elevated PowerShell script and read back its JSON result. */
async function runElevated(script, { timeout = 3600000 } = {}) {
  const tmpDir = process.env.TEMP || process.env.TMP || '.';
  const stamp = Date.now().toString(36);
  const scriptPath = path.join(tmpDir, `diskwarden_${stamp}.ps1`);
  const outPath = path.join(tmpDir, `diskwarden_${stamp}.json`);

  // Write with a BOM so PowerShell reads any non-ASCII correctly.
  await fsp.writeFile(scriptPath, '\uFEFF' + `${script}\n`, 'utf8');

  const launcher =
    `$ErrorActionPreference='Continue';` +
    `$r = & '${scriptPath.replace(/'/g, "''")}' *>&1 | Select-Object -Last 1;` +
    `Set-Content -LiteralPath '${outPath.replace(/'/g, "''")}' -Value $r -Encoding UTF8`;

  const r = await run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `$p = Start-Process powershell -Verb RunAs -PassThru -Wait -WindowStyle Hidden ` +
        `-ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-Command','${launcher.replace(/'/g, "''")}'); ` +
        `exit $p.ExitCode`,
    ],
    { timeout }
  );

  let payload = null;
  try {
    payload = JSON.parse((await fsp.readFile(outPath, 'utf8')).trim());
  } catch {
    /* the user may have declined the UAC prompt */
  }
  await fsp.rm(scriptPath, { force: true }).catch(() => {});
  await fsp.rm(outPath, { force: true }).catch(() => {});

  if (!payload) {
    return { ok: false, cancelled: r.code !== 0, results: [], error: 'UAC 被取消或提權執行失敗' };
  }
  return { ok: true, results: Array.isArray(payload) ? payload : [payload] };
}

async function compactVhdx(paths, opts) {
  return runElevated(buildCompactScript(paths, opts));
}

/** Elevated Windows actions that the unprivileged process cannot do. */
async function runElevatedWindows(ids) {
  const parts = ["$ErrorActionPreference='Continue'", '$out=[System.Collections.Generic.List[object]]::new()'];

  for (const id of ids) {
    if (id === 'win.hiberfil') {
      parts.push(`
$p = Join-Path $env:SystemDrive 'hiberfil.sys'
$before = 0
try { $before = (Get-Item -LiteralPath $p -Force).Length } catch {}
powercfg.exe /hibernate off | Out-Null
Start-Sleep -Seconds 2
$still = Test-Path -LiteralPath $p
$out.Add([pscustomobject]@{ id='win.hiberfil'; freed=[long]$(if($still){0}else{$before}); ok=(-not $still); note=$(if($still){'停用失敗'}else{'已停用休眠並移除 hiberfil.sys'}) })`);
    } else if (id === 'win.windowsold') {
      parts.push(`
$p = Join-Path $env:SystemDrive 'Windows.old'
$before = 0
if (Test-Path -LiteralPath $p) {
  try { $before = (Get-ChildItem -LiteralPath $p -Recurse -Force -EA SilentlyContinue | Measure-Object -Property Length -Sum).Sum } catch {}
  takeown /F $p /R /D Y | Out-Null
  icacls $p /grant "$($env:USERNAME):(F)" /T /C | Out-Null
  Remove-Item -LiteralPath $p -Recurse -Force -EA SilentlyContinue
}
$gone = -not (Test-Path -LiteralPath $p)
$out.Add([pscustomobject]@{ id='win.windowsold'; freed=[long]$(if($gone){$before}else{0}); ok=$gone; note=$(if($gone){'已移除 Windows.old'}else{'部分檔案無法移除'}) })`);
    } else if (id === 'win.update' || id === 'win.delivery' || id === 'win.prefetch') {
      const dir =
        id === 'win.update'
          ? '$env:SystemRoot + "\\SoftwareDistribution\\Download"'
          : id === 'win.delivery'
            ? '$env:SystemRoot + "\\SoftwareDistribution\\DeliveryOptimization"'
            : '$env:SystemRoot + "\\Prefetch"';
      parts.push(`
$d = ${dir}
$before = 0
if (Test-Path -LiteralPath $d) {
  try { $before = (Get-ChildItem -LiteralPath $d -Recurse -Force -EA SilentlyContinue | Measure-Object -Property Length -Sum).Sum } catch {}
  Get-ChildItem -LiteralPath $d -Force -EA SilentlyContinue | Remove-Item -Recurse -Force -EA SilentlyContinue
}
$after = 0
if (Test-Path -LiteralPath $d) { try { $after = (Get-ChildItem -LiteralPath $d -Recurse -Force -EA SilentlyContinue | Measure-Object -Property Length -Sum).Sum } catch {} }
$sv = if (($before - $after) -gt 0) { [long]($before - $after) } else { [long]0 }
$out.Add([pscustomobject]@{ id='${id}'; freed=$sv; ok=$true; note='已清理' })`);
    }
  }

  parts.push('$out | ConvertTo-Json -Compress -AsArray');
  return runElevated(parts.join("\n"));
}

module.exports = { runItem, runBatch, compactVhdx, runElevatedWindows, emptyDir, buildCompactScript };
