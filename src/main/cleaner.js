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
const { run, psJson, docker, bytes, expand, parseDockerSize } = require('./util');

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

// Maps a scanner item id to the exact directories it is allowed to clear.
// Derived from the scanner's own target table so the two can never drift: a
// directory is cleanable here if and only if it is measured there. Elevated
// targets are left out on purpose — those go through runElevatedWindows().
const { WIN_TARGETS } = require('./scanner');
const scannedFiles=require('./scanned-files');
const DIR_ACTIONS = Object.fromEntries(
  WIN_TARGETS
    .filter((t) => (t.dir || t.dirs) && !t.needsAdmin)
    .map((t) => [t.id, { dirs: t.dirs || [t.dir], filter: t.filter || null, scoped:scannedFiles.supported(t) }])
);

/**
 * Execute one cleanup item.
 * Notes are returned as {noteKey, noteVars} so the renderer can localise them;
 * the cleaner never formats user-facing text itself.
 * @param {object} item  the scanner item (needs at least .id)
 * @param {function} log emits progress keys to the renderer
 * @returns {{freed:number, noteKey:string, noteVars?:object, ok:boolean}}
 */
async function runItem(item, log, retention) {
  const id = item.id;

  // ---- Docker -------------------------------------------------------------
  if (id === 'docker.buildcache') {
    const args=require('./developer-tools').pruneArgs(retention);
    const r = await docker(args, { timeout: 900000 });
    return { ok: Boolean(r && !r.failed), freed: reclaimedFrom(r), note: 'docker '+args.join(' ') };
  }

  if (id === 'docker.images.unused') {
    const r = await docker(['image', 'prune', '-a', '-f'], { timeout: 900000 });
    return { ok: Boolean(r && !r.failed), freed: reclaimedFrom(r), note: 'docker image prune -a' };
  }

  if (id === 'docker.containers.stopped') {
    const r = await docker(['container', 'prune', '-f'], { timeout: 300000 });
    return { ok: Boolean(r && !r.failed), freed: reclaimedFrom(r), note: 'docker container prune' };
  }

  if (id === 'docker.volumes.orphan') {
    const r = await docker(['volume', 'prune', '-a', '-f'], { timeout: 600000 });
    return { ok: Boolean(r && !r.failed), freed: reclaimedFrom(r), note: 'docker volume prune -a' };
  }

  // One image, by id. No -f: if a container has started using it since the
  // scan, Docker refuses and the row reports that instead of orphaning the
  // container's image.
  if (id.startsWith('docker.image:')) {
    const imageId = id.slice('docker.image:'.length);
    if (!/^[0-9a-f]{6,64}$/i.test(imageId)) return { ok: false, freed: 0, noteKey: 'clean.unknown', noteVars: { id } };
    const r = await docker(['rmi', imageId], { timeout: 300000 });
    const ok = Boolean(r && !r.failed);
    return ok
      ? { ok, freed: item.size || 0, note: `docker rmi ${imageId}` }
      : { ok, freed: 0, note: ((r && (r.stderr || r.stdout)) || 'docker rmi failed').trim().split('\n')[0] };
  }

  // ---- Windows directories ------------------------------------------------
  if (DIR_ACTIONS[id]) {
    const spec = DIR_ACTIONS[id];
    if(spec.scoped) return scannedFiles.removeReviewed(item,spec.dirs.map(expand),spec.filter,log);
    let freed = 0;
    let removed = 0;
    let skipped = 0;
    for (const d of spec.dirs.map(expand)) {
      const r = await emptyDir(d, { filter: spec.filter });
      freed += r.freed;
      removed += r.removed;
      skipped += r.skipped;
    }
    return {
      ok: true,
      freed,
      noteKey: skipped ? 'clean.removedSkipped' : 'clean.removed',
      noteVars: { n: removed, skipped },
    };
  }

  // ---- Recycle bin --------------------------------------------------------
  if (id === 'win.recyclebin') {
    const before = item.size || 0;
    const r = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '$ErrorActionPreference="Stop"; Clear-RecycleBin -Force -ErrorAction Stop'],
      { timeout: 300000 }
    );
    return { ok: !r.failed, freed: r.failed?0:before, noteKey: 'clean.recycleDone' };
  }

  // ---- Elevated-only actions ---------------------------------------------
  if (id === 'win.windowsold') {
    return { ok: false, freed: 0, noteKey: 'clean.needAdminWinold', needsAdmin: true };
  }
  if (id === 'win.hiberfil') {
    return { ok: false, freed: 0, noteKey: 'clean.needAdminHiber', needsAdmin: true };
  }
  if (id.startsWith('vhdx:')) {
    return { ok: false, freed: 0, noteKey: 'clean.needAdminVhdx', needsAdmin: true };
  }

  return { ok: false, freed: 0, noteKey: 'clean.unknown', noteVars: { id } };
}

function reclaimedFrom(r) {
  if (!r || r.failed) return 0;
  const m = (r.stdout || '').match(/Total reclaimed space:\s*([\d.]+\s*[KMGTP]?i?B)/i);
  return parseDockerSize(m?.[1]);
}

/** Run a batch, reporting progress per item. Progress carries the item id so
 *  the renderer can name it in the current language. */
async function runBatch(items, onProgress, retention) {
  const results = [];
  let done = 0;
  for (const it of items) {
    onProgress?.({ phase: 'item', id: it.id, done, total: items.length });
    let res;
    try {
      res = await runItem(it, (n,count)=>onProgress?.({phase:'files',id:it.id,n,count,done:done+n/count,total:items.length}), retention);
    } catch (e) {
      res = { ok: false, freed: 0, noteKey: 'log.error', noteVars: { msg: e.message } };
    }
    done += 1;
    results.push({ id: it.id, ...res });
    onProgress?.({ phase: 'done-item', id: it.id, done, total: items.length });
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
 *
 * The elevated process is a black box to us — we cannot read its stdout,
 * because it is a separate privileged process writing to its own console. So
 * it appends progress lines to a file that the unprivileged side tails. That
 * matters more here than anywhere else in the app: compacting a single large
 * VHDX measured at 255 seconds, and with the stop/shutdown/restart around it
 * the whole operation can sit for five minutes. Without a running commentary
 * it is indistinguishable from a hang.
 */
function buildCompactScript(vhdxPaths, { restartDocker = true, progressPath = null } = {}) {
  const list = vhdxPaths.map((p) => `'${p.replace(/'/g, "''")}'`).join(',');

  // Every emitted line is one JSON object, appended. Failure to write progress
  // must never break the actual work, hence the try/catch on each call.
  const emit = progressPath
    ? `
function Emit($step, $detail, $i, $n, $pct = -1) {
  try {
    $o = [pscustomobject]@{ step=$step; detail=$detail; i=$i; n=$n; pct=$pct; at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
    Add-Content -LiteralPath '${progressPath.replace(/'/g, "''")}' -Value ($o | ConvertTo-Json -Compress) -Encoding UTF8 -EA SilentlyContinue
  } catch {}
}`
    : 'function Emit($step, $detail, $i, $n, $pct = -1) {}';

  return `
$ErrorActionPreference = 'Continue'
${emit}
$out = [System.Collections.Generic.List[object]]::new()
$paths = @(${list})

Emit 'stopping-docker' '' 0 0
foreach ($n in 'Docker Desktop','com.docker.backend','com.docker.build','dockerd','vpnkit','vpnkit-bridge') {
  Get-Process -Name $n -EA SilentlyContinue | ForEach-Object { Stop-Process -Id $_.Id -Force -EA SilentlyContinue }
}
Start-Sleep -Seconds 3

Emit 'stopping-wsl' '' 0 0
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
  Emit 'waiting-wsl' ($running -join ', ') ([int]$sw.Elapsed.TotalSeconds) 60
}
Emit 'wsl-stopped' '' 0 0
Start-Sleep -Seconds 3

$idx = 0
foreach ($p in $paths) {
  $idx++
  if (-not (Test-Path -LiteralPath $p)) { continue }
  $before = (Get-Item -LiteralPath $p).Length
  Emit 'compacting' (Split-Path $p -Leaf) $idx $paths.Count
  $engine = 'none'; $err = $null
  if (Get-Command Optimize-VHD -EA SilentlyContinue) {
    # Optimize-VHD reports real progress through PowerShell's progress stream,
    # but a direct call throws it away. Run it as a job so the stream can be
    # polled: this is a measured percentage from the engine doing the work,
    # not a timer pretending to be one.
    try {
      $job = Start-Job -ScriptBlock { param($vhd) Optimize-VHD -Path $vhd -Mode Full -EA Stop } -ArgumentList $p
      $last = -1
      while ($job.State -eq 'Running') {
        $pr = $job.ChildJobs[0].Progress
        if ($pr -and $pr.Count -gt 0) {
          $pct = $pr[$pr.Count - 1].PercentComplete
          if ($pct -ne $null -and $pct -ge 0 -and $pct -ne $last) {
            $last = $pct
            Emit 'compacting' (Split-Path $p -Leaf) $idx $paths.Count $pct
          }
        }
        Start-Sleep -Milliseconds 700
      }
      Receive-Job $job -ErrorAction Stop | Out-Null
      Remove-Job $job -Force -EA SilentlyContinue
      $engine = 'Optimize-VHD'
    }
    catch {
      $err = $_.Exception.Message
      if ($job) { Remove-Job $job -Force -EA SilentlyContinue }
    }
  }
  if ($engine -eq 'none') {
    Emit 'compacting-diskpart' (Split-Path $p -Leaf) $idx $paths.Count
    $tmp = Join-Path $env:TEMP ('dw_' + [guid]::NewGuid().ToString('N') + '.txt')
    $script = "select vdisk file=\`"$p\`"\`r\`nattach vdisk readonly\`r\`ncompact vdisk\`r\`ndetach vdisk\`r\`nexit"
    [System.IO.File]::WriteAllText($tmp, $script, [System.Text.Encoding]::ASCII)
    # DiskPart prints its progress ('xx percent completed', localised) to
    # stdout as it works. Redirect that to a file and poll it, so this path
    # reports a percentage too instead of going quiet for minutes.
    $dpOut = Join-Path $env:TEMP ('dw_dp_' + [guid]::NewGuid().ToString('N') + '.txt')
    try {
      $proc = Start-Process diskpart.exe -ArgumentList "/s \`"$tmp\`"" -RedirectStandardOutput $dpOut -WindowStyle Hidden -PassThru
      $lastDp = -1
      while (-not $proc.HasExited) {
        $txt = ''
        try { $txt = [System.IO.File]::ReadAllText($dpOut) } catch {}
        # Take the LAST number in the output: the percent counter is the only
        # thing DiskPart updates while compacting, whatever the UI language.
        $m = [regex]::Matches($txt, '(\d{1,3})')
        if ($m.Count -gt 0) {
          $v = [int]$m[$m.Count - 1].Value
          if ($v -ge 0 -and $v -le 100 -and $v -ne $lastDp) {
            $lastDp = $v
            Emit 'compacting' (Split-Path $p -Leaf) $idx $paths.Count $v
          }
        }
        Start-Sleep -Milliseconds 700
      }
      if ($proc.ExitCode -eq 0) { $engine = 'DiskPart'; $err = $null }
      else { $err = "diskpart exit $($proc.ExitCode)" }
    }
    catch { $err = $_.Exception.Message }
    finally {
      Remove-Item -LiteralPath $tmp -Force -EA SilentlyContinue
      Remove-Item -LiteralPath $dpOut -Force -EA SilentlyContinue
    }
  }
  $after = (Get-Item -LiteralPath $p).Length
  # Compare explicitly: [Math]::Max(0,$x) infers Int32 and overflows past 2 GB.
  $saved = if (($before - $after) -gt 0) { [long]($before - $after) } else { [long]0 }
  Emit 'compacted' (Split-Path $p -Leaf) $idx $paths.Count
  $out.Add([pscustomobject]@{ path=$p; before=[long]$before; after=[long]$after; saved=$saved; engine=$engine; error=$err })
}

${restartDocker ? `
Emit 'restarting-docker' '' 0 0
` : ''}

Emit 'done' '' 0 0
# The -AsArray switch is PowerShell 7 only and throws on Windows PowerShell
# 5.1, where the script would return that error text instead of JSON. This
# form is valid on both, and @() keeps one result an array, not a bare object.
ConvertTo-Json -InputObject @($out) -Compress
`.trim();
}

/** Run an elevated PowerShell script and read back its JSON result.
 *  When `progressPath` is given, the file is tailed while the elevated process
 *  runs and each appended line is handed to `onStep`. */
async function runElevated(script, { timeout = 3600000, progressPath = null, onStep = null } = {}) {
  const tmpDir = process.env.TEMP || process.env.TMP || '.';
  const stamp = Date.now().toString(36);
  const scriptPath = path.join(tmpDir, `diskwarden_${stamp}.ps1`);
  const outPath = path.join(tmpDir, `diskwarden_${stamp}.json`);

  // Write with a BOM so PowerShell reads any non-ASCII correctly.
  await fsp.writeFile(scriptPath, '\uFEFF' + `${script}\n`, 'utf8');

  // Poll the progress file rather than watching it: fs.watch on Windows misses
  // appends from another process often enough to be useless here, and a 400 ms
  // poll costs nothing next to an operation measured in minutes.
  //
  // Deliberately NOT pre-creating the file: writing an empty file here races
  // the elevated process's first Add-Content and can truncate it away. A
  // missing file simply means "nothing yet".
  let tail = null;
  if (progressPath && onStep) {
    let seen = 0;
    tail = setInterval(() => {
      let text = '';
      try {
        text = fs.readFileSync(progressPath, 'utf8');
      } catch {
        return; // not created yet
      }
      // PowerShell's -Encoding UTF8 writes a BOM at the start of the file, so
      // the FIRST line arrives as "\uFEFF{...}" and JSON.parse rejects it.
      // That line is 'stopping-docker' — the one the user most needs to see.
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      for (const line of lines.slice(seen)) {
        try {
          onStep(JSON.parse(line));
        } catch {
          /* a partially flushed line; it will be complete on the next tick */
        }
      }
      seen = lines.length;
    }, 400);
  }

  const launcher =
    `$ErrorActionPreference='Continue';` +
    `$r = & '${scriptPath.replace(/'/g, "''")}' *>&1 | Select-Object -Last 1;` +
    `Set-Content -LiteralPath '${outPath.replace(/'/g, "''")}' -Value $r -Encoding UTF8`;

  let r;
  try {
    r = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `$p = Start-Process powershell -Verb RunAs -PassThru -WindowStyle Hidden ` +
          `-ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-Command','${launcher.replace(/'/g, "''")}'); ` +
          // .WaitForExit() waits for THIS process only. -Wait on Windows
          // PowerShell waits for the whole descendant tree -- and anything the
          // elevated script leaves running (a relaunched Docker Desktop) kept
          // this wrapper alive forever, which is exactly the hang the user saw
          // after "compaction finished".
          `$p.WaitForExit(); exit $p.ExitCode`,
      ],
      { timeout }
    );
  } finally {
    if (tail) clearInterval(tail);
  }

  let payload = null;
  try {
    payload = JSON.parse((await fsp.readFile(outPath, 'utf8')).trim());
  } catch {
    /* the user may have declined the UAC prompt */
  }
  await fsp.rm(scriptPath, { force: true }).catch(() => {});
  await fsp.rm(outPath, { force: true }).catch(() => {});
  if (progressPath) await fsp.rm(progressPath, { force: true }).catch(() => {});

  if (!payload) {
    return { ok: false, cancelled: r.code !== 0, results: [], errorKey: 'clean.uacCancelled' };
  }
  return { ok: true, results: Array.isArray(payload) ? payload : [payload] };
}

async function compactVhdx(paths, opts = {}) {
  const tmpDir = process.env.TEMP || process.env.TMP || '.';
  const progressPath = path.join(tmpDir, `diskwarden_progress_${Date.now().toString(36)}.jsonl`);
  const script = buildCompactScript(paths, { ...opts, progressPath });
  const r = await runElevated(script, { progressPath, onStep: opts.onStep || null });
  // Docker Desktop is relaunched from HERE, unprivileged and detached, not
  // from inside the elevated script: a child of that script kept the -Wait
  // wrapper alive after 'done', so the dialog hung on a finished job. It also
  // means Docker no longer runs elevated as a side effect.
  if (opts.restartDocker) restartDockerDesktop();
  return r;
}

/** Fire-and-forget launch of Docker Desktop from the unprivileged app. */
function restartDockerDesktop() {
  const { spawn } = require('node:child_process');
  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker', 'Docker', 'Docker Desktop.exe'),
  ];
  try {
    const out = require('node:child_process').execFileSync('reg', [
      'query', 'HKLM\\SOFTWARE\\Docker Inc.\\Docker\\1.0', '/v', 'InstallPath',
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(/InstallPath\s+REG_SZ\s+(.+)/);
    if (m) candidates.unshift(path.join(m[1].trim(), 'Docker Desktop.exe'));
  } catch { /* registry key absent; fall back to the default path */ }
  for (const exe of candidates) {
    if (!fs.existsSync(exe)) continue;
    const child = spawn(exe, [], { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  }
  return false;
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
$out.Add([pscustomobject]@{ id='win.hiberfil'; freed=[long]$(if($still){0}else{$before}); ok=(-not $still); noteKey=$(if($still){'clean.hiberFail'}else{'clean.hiberOk'}) })`);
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
$out.Add([pscustomobject]@{ id='win.windowsold'; freed=[long]$(if($gone){$before}else{0}); ok=$gone; noteKey=$(if($gone){'clean.winoldOk'}else{'clean.winoldPartial'}) })`);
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
$out.Add([pscustomobject]@{ id='${id}'; freed=$sv; ok=$true; noteKey='clean.cleaned' })`);
    }
  }

  parts.push('ConvertTo-Json -InputObject @($out) -Compress');
  return runElevated(parts.join("\n"));
}

module.exports = { runItem, runBatch, compactVhdx, runElevatedWindows, emptyDir, buildCompactScript };
