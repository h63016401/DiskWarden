// Run a CDP-based verification script against a throwaway app instance.
//
// Why this exists: verify:i18n and verify:analyze both need the app running
// with a debugging port, and the obvious way to provide that — launch it in
// the foreground from a shell — never returns, because a GUI process holds the
// terminal until its window closes. Every such run left a background session
// hanging until something else killed it. That is where a string of spurious
// non-zero exits came from during development.
//
// So: spawn detached, wait for CDP to actually answer (not a guessed sleep),
// run the check, and always tear the instance down — including on Ctrl-C.
//
// Usage: node scripts/with-app.cjs <port> <script> [args…]

const { spawn, spawnSync } = require('child_process');
const path = require('path');

const [, , portArg, script, ...rest] = process.argv;
if (!portArg || !script) {
  console.error('usage: node scripts/with-app.cjs <port> <script> [args…]');
  process.exit(2);
}
const PORT = Number(portArg);
const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Kill any instance already holding the single-instance lock, or ours never
 *  gets a window and the checks fail for the wrong reason. */
function killExisting() {
  spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', 'Get-Process DiskWarden,electron -EA SilentlyContinue | Stop-Process -Force'],
    { stdio: 'ignore' }
  );
}

async function waitForCdp(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await r.json();
      if (list.some((t) => t.type === 'page' && t.url.includes('index.html'))) return true;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  return false;
}

(async () => {
  killExisting();
  await sleep(1500);

  // detached + ignored stdio: the child owns its own lifetime and this process
  // is never blocked waiting for a window to close.
  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();

  let code = 1;
  const teardown = () => {
    try {
      process.kill(child.pid);
    } catch { /* already gone */ }
    killExisting();
  };
  process.on('SIGINT', () => { teardown(); process.exit(130); });

  try {
    if (!await waitForCdp()) {
      console.error(`app never opened a debuggable page on ${PORT}`);
      teardown();
      process.exit(1);
    }

    const runner = script.endsWith('.mjs') ? process.execPath : process.execPath;
    const r = spawnSync(runner, [path.join(ROOT, script), ...rest], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, DW_CDP_PORT: String(PORT) },
    });
    code = r.status ?? 1;
  } finally {
    teardown();
  }

  process.exit(code);
})();
