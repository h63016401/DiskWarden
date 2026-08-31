// The compact script is a PowerShell program built inside a JS template
// literal, so every backslash and backtick passes through two escaping layers.
// An edit that looks harmless can silently double them — a registry path
// becoming 'HKLM:\\\\SOFTWARE' still parses as PowerShell but points nowhere,
// and the failure only shows up as "Docker did not restart" minutes later.
//
// So: generate the script and assert on the actual emitted text.

const { buildCompactScript } = require('../src/main/cleaner');

let fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fail += 1;
};

const s = buildCompactScript(
  ['C:\\Users\\x\\AppData\\Local\\Docker\\wsl\\disk\\docker_data.vhdx'],
  { restartDocker: true, progressPath: 'C:\\Temp\\dw_progress.jsonl' }
);

// --- escaping ---------------------------------------------------------------
// The Docker relaunch used to live in the elevated script (with registry and
// exe paths whose backslash escaping broke twice). It moved to the app side:
// a child left behind by the elevated script kept the -Wait wrapper alive
// after 'done', hanging the dialog on a finished job. The script must NOT
// launch Docker any more -- the app does it unprivileged and detached.
check('elevated script does not relaunch Docker itself', !s.includes('Docker Desktop.exe'));
check('restart step only emits, never spawns', !/restarting-docker[\s\S]{0,200}Start-Process/.test(s));
check('no quadruple backslashes anywhere', !/\\{4}/.test(s));

// diskpart needs literal quotes around the path; in PowerShell that is a
// backtick-escaped quote inside a double-quoted string.
check('diskpart script escapes its quotes', s.includes('select vdisk file=`"$p`"'));
check('diskpart uses CRLF line breaks', s.includes('`r`n'));

// --- progress ---------------------------------------------------------------
check('Emit function is defined', /function Emit\(\$step, \$detail, \$i, \$n(, \$pct = -1)?\)/.test(s));
// The percentage parameter is what carries Optimize-VHD's real progress.
check('Emit carries a percentage', /function Emit\([^)]*\$pct/.test(s));
check('percentage reaches the JSON line', /pct=\$pct/.test(s));
check('progress path is embedded', s.includes('C:\\Temp\\dw_progress.jsonl'));

for (const step of [
  'stopping-docker', 'stopping-wsl', 'waiting-wsl', 'wsl-stopped',
  'compacting', 'compacted', 'restarting-docker', 'done',
]) {
  check(`emits '${step}'`, s.includes(`Emit '${step}'`));
}

// --- structure --------------------------------------------------------------
check('vhdx path is quoted', s.includes("'C:\\Users\\x\\AppData\\Local\\Docker\\wsl\\disk\\docker_data.vhdx'"));
check('still emits JSON at the end', /ConvertTo-Json -InputObject @\(\$out\) -Compress\s*$/.test(s.trim()));
check('Int32 overflow guard kept', s.includes('[long]($before - $after)'));
check('WSL shutdown is verified, not assumed', s.includes('--list --running --quiet'));

// Without a progress path the Emit calls must become harmless no-ops rather
// than referencing a file that does not exist.
const noProg = buildCompactScript(['C:\\a.vhdx'], { restartDocker: false });
check('no-progress build stubs Emit', /function Emit\(\$step, \$detail, \$i, \$n(, \$pct = -1)? \{\}/.test(noProg)
  || noProg.includes('function Emit($step, $detail, $i, $n, $pct = -1) {}'));
// The job wrapper is what makes a real percentage possible; without it
// Optimize-VHD's progress stream is discarded and the bar has nothing to show.
check('Optimize-VHD runs as a job so its progress can be read', s.includes('Start-Job'));
check('progress stream is polled', s.includes('.Progress'));
check('percentage comes from the engine', s.includes('PercentComplete'));

// -AsArray is PowerShell 7+ only. Windows ships 5.1, where it throws and the
// script returns an error string instead of JSON -- which the app reads as a
// cancelled UAC prompt even though the compaction succeeded. This shipped
// broken in 1.2.0 and only surfaced because the progress file stayed behind.
// Match actual USE, not the word appearing in a comment that explains why it
// is avoided. `s.includes('-AsArray')` would fail on its own explanation.
check('does not use the PS7-only -AsArray', !/ConvertTo-Json[^\r\n]*-AsArray/.test(s));
check('result is still forced to an array', /ConvertTo-Json -InputObject @\(\$out\)/.test(s));
check('no-progress build omits restart block', !noProg.includes('restarting-docker'));

// --- syntax ---------------------------------------------------------------------
// A parse check is the only way to know the generated program is even valid.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = path.join(os.tmpdir(), `dw_syntax_${Date.now()}.ps1`);
fs.writeFileSync(tmp, '\uFEFF' + s, 'utf8');
try {
  execFileSync('powershell.exe', [
    '-NoProfile', '-Command',
    `$e=$null; [System.Management.Automation.Language.Parser]::ParseFile('${tmp}', [ref]$null, [ref]$e) | Out-Null; ` +
      `if ($e.Count) { $e | ForEach-Object { $_.Message }; exit 1 } else { exit 0 }`,
  ], { stdio: 'pipe' });
  check('generated PowerShell parses', true);
} catch (e) {
  check('generated PowerShell parses', false, String(e.stdout || e.message).slice(0, 200));
} finally {
  fs.rmSync(tmp, { force: true });
}

// --- runtime ----------------------------------------------------------------
// Parsing is not enough. `-AsArray` parses perfectly and only fails when the
// line RUNS on PowerShell 5.1, which is what shipped broken in 1.2.0. So run
// the tail of the script for real against a stub $out and confirm it produces
// JSON rather than an error string.
const tailProbe = `
$out = [System.Collections.Generic.List[object]]::new()
$out.Add([pscustomobject]@{ path='C:\\x.vhdx'; before=[long]100; after=[long]50; saved=[long]50; engine='Optimize-VHD'; error=$null })
${s.slice(s.lastIndexOf('ConvertTo-Json'))}
`;
const tmp2 = path.join(os.tmpdir(), `dw_runtime_${Date.now()}.ps1`);
fs.writeFileSync(tmp2, '\uFEFF' + tailProbe, 'utf8');
try {
  const out = execFileSync('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp2],
    { stdio: 'pipe', encoding: 'utf8' }).trim();
  let parsed = null;
  try { parsed = JSON.parse(out.replace(/^\uFEFF/, '')); } catch { /* not JSON */ }
  check('result line emits real JSON at runtime', parsed !== null, parsed ? '' : out.slice(0, 90));
  check('result is a JSON array', Array.isArray(parsed), parsed ? typeof parsed : '');
  check('one compacted disk survives the round trip',
    Array.isArray(parsed) && parsed.length === 1 && parsed[0].saved === 50,
    Array.isArray(parsed) ? `len=${parsed.length}` : '');
} catch (e) {
  check('result line emits real JSON at runtime', false, String(e.stdout || e.message).slice(0, 120));
} finally {
  fs.rmSync(tmp2, { force: true });
}

console.log(fail ? `\n${fail} check(s) failed` : '\ncompact script OK');
process.exit(fail ? 1 : 0);
