// The progress pipeline crosses a privilege boundary: an elevated PowerShell
// process appends JSON lines to a file, and the unprivileged app tails it.
// That is easy to get subtly wrong (encoding, partial lines, ordering), and a
// failure means the user stares at a frozen dialog for five minutes.
//
// This exercises the real tail loop against a real PowerShell process writing
// the real Emit function — without elevation, and without touching any VHDX.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { buildCompactScript } = require('../src/main/cleaner');

let fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fail += 1;
};

const progressPath = path.join(os.tmpdir(), `dw_test_progress_${Date.now()}.jsonl`);

// Pull the Emit definition out of a real generated script, so this tests what
// actually ships rather than a re-typed copy.
const full = buildCompactScript(['C:\\nonexistent.vhdx'], { progressPath, restartDocker: false });
const emitDef = full.slice(full.indexOf('function Emit'), full.indexOf('$out = [System'));

const script = `
${emitDef}
Emit 'stopping-docker' '' 0 0
Start-Sleep -Milliseconds 300
Emit 'waiting-wsl' 'Ubuntu-22.04' 4 60
Start-Sleep -Milliseconds 300
Emit 'compacting' 'docker_data.vhdx' 1 2
Start-Sleep -Milliseconds 300
Emit 'compacted' 'docker_data.vhdx' 1 2
Emit 'done' '' 0 0
`;

const scriptPath = path.join(os.tmpdir(), `dw_test_emit_${Date.now()}.ps1`);
fs.writeFileSync(scriptPath, '\uFEFF' + script, 'utf8');

(async () => {
  const seen = [];
  let cursor = 0;
  // Do NOT pre-create the file: that is exactly the race this test caught —
  // truncating it here can erase the first line the writer already appended.

  // Same tail loop as runElevated.
  const tail = setInterval(() => {
    let text = '';
    try {
      text = fs.readFileSync(progressPath, 'utf8');
    } catch {
      return;
    }
    // Mirror the production reader: PowerShell writes a UTF-8 BOM, which makes
    // the first line unparseable unless it is stripped.
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    for (const line of lines.slice(cursor)) {
      try {
        seen.push(JSON.parse(line));
      } catch { /* torn write */ }
    }
    cursor = lines.length;
  }, 200);

  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
    stdio: 'ignore',
  });
  await new Promise((r) => child.on('exit', r));
  await new Promise((r) => setTimeout(r, 700)); // let the tail catch the last lines
  clearInterval(tail);

  console.log(`  captured ${seen.length} step(s)`);
  check('received every emitted step', seen.length === 5, `got ${seen.length}`);
  check('steps arrive in order', seen.map((s) => s.step).join(',') ===
    'stopping-docker,waiting-wsl,compacting,compacted,done',
    seen.map((s) => s.step).join(','));

  const compacting = seen.find((s) => s.step === 'compacting');
  check('detail survives the round trip', compacting?.detail === 'docker_data.vhdx', compacting?.detail);
  check('counters survive', compacting?.i === 1 && compacting?.n === 2, `i=${compacting?.i} n=${compacting?.n}`);
  check('timestamps are present', seen.every((s) => typeof s.at === 'number' && s.at > 0));

  const waiting = seen.find((s) => s.step === 'waiting-wsl');
  check('distro name survives', waiting?.detail === 'Ubuntu-22.04', waiting?.detail);

  // Guard the specific failure this test was written for: PowerShell's UTF8
  // encoding prefixes a BOM, so a reader that does not strip it loses the very
  // first step — 'stopping-docker', the one that answers "did it start?".
  const rawBytes = fs.readFileSync(progressPath);
  const hasBom = rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf;
  check('file really does carry a BOM (so the strip is load-bearing)', hasBom);
  check('first step survived the BOM', seen[0]?.step === 'stopping-docker', seen[0]?.step);

  // Every step the main process maps must be a real key in both catalogues.
  const { CATALOGUES } = require('../src/shared/i18n.js');
  const steps = ['stopping-docker', 'stopping-wsl', 'waiting-wsl', 'wsl-stopped',
    'compacting', 'compacting-diskpart', 'compacted', 'restarting-docker', 'done', 'working'];
  const missing = steps.filter((s) => !CATALOGUES.en[`compact.step.${s}`] || !CATALOGUES['zh-TW'][`compact.step.${s}`]);
  check('every step has both translations', missing.length === 0, missing.join(', '));

  fs.rmSync(scriptPath, { force: true });
  fs.rmSync(progressPath, { force: true });

  console.log(fail ? `\n${fail} check(s) failed` : '\nprogress pipeline OK');
  process.exit(fail ? 1 : 0);
})();
