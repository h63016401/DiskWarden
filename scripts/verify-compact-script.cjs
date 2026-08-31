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
check(
  'registry path has single backslashes',
  s.includes("'HKLM:\\SOFTWARE\\Docker Inc.\\Docker\\1.0'"),
  s.match(/HKLM:[^']*/)?.[0] || '(not found)'
);
check(
  'Docker exe fallback path is single-escaped',
  s.includes("'Docker\\Docker\\Docker Desktop.exe'")
);
check('no quadruple backslashes anywhere', !/\\{4}/.test(s));

// diskpart needs literal quotes around the path; in PowerShell that is a
// backtick-escaped quote inside a double-quoted string.
check('diskpart script escapes its quotes', s.includes('select vdisk file=`"$p`"'));
check('diskpart uses CRLF line breaks', s.includes('`r`n'));

// --- progress ---------------------------------------------------------------
check('Emit function is defined', /function Emit\(\$step, \$detail, \$i, \$n\)/.test(s));
check('progress path is embedded', s.includes('C:\\Temp\\dw_progress.jsonl'));

for (const step of [
  'stopping-docker', 'stopping-wsl', 'waiting-wsl', 'wsl-stopped',
  'compacting', 'compacted', 'restarting-docker', 'done',
]) {
  check(`emits '${step}'`, s.includes(`Emit '${step}'`));
}

// --- structure --------------------------------------------------------------
check('vhdx path is quoted', s.includes("'C:\\Users\\x\\AppData\\Local\\Docker\\wsl\\disk\\docker_data.vhdx'"));
check('still emits JSON at the end', s.trim().endsWith('$out | ConvertTo-Json -Compress -AsArray'));
check('Int32 overflow guard kept', s.includes('[long]($before - $after)'));
check('WSL shutdown is verified, not assumed', s.includes('--list --running --quiet'));

// Without a progress path the Emit calls must become harmless no-ops rather
// than referencing a file that does not exist.
const noProg = buildCompactScript(['C:\\a.vhdx'], { restartDocker: false });
check('no-progress build stubs Emit', noProg.includes('function Emit($step, $detail, $i, $n) {}'));
check('no-progress build omits restart block', !noProg.includes('restarting-docker'));

// --- syntax -----------------------------------------------------------------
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

console.log(fail ? `\n${fail} check(s) failed` : '\ncompact script OK');
process.exit(fail ? 1 : 0);
