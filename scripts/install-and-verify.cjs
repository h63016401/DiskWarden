// Install the freshly built package and verify it actually came up.
//
// Why this is not just `installer /S && sleep 12 && launch <exe>`:
//
// 1. Launching a GUI exe in the FOREGROUND from bash does not return — bash
//    waits for the window to close. Reproduced directly: after the same sleep
//    the exe existed at 235 MB and the app was running, and the shell still
//    sat there until killed 178s later. Background sessions written that way
//    hang indefinitely and get torn down by whatever cleans up next, which is
//    where the stray non-zero exits came from. (The exact 127 was never
//    reproducible in isolation — five variants all reported 0 — so the hang
//    is the established fact, not the specific code.)
// 2. NSIS returns exit 0 when the installer STARTS, not when it finishes, so
//    a fixed sleep is guessing at a duration rather than waiting for a signal.
//
// So: detach the launch (never block on a GUI process), and poll for real
// state instead of sleeping.
//
// Usage: node scripts/install-and-verify.cjs [--fresh]
//   --fresh  removes settings.json first, to test first-run behaviour
//            (e.g. that the language follows the system locale)

const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Read the version from package.json rather than hardcoding it: a hardcoded
// installer name silently stops matching the moment the version is bumped,
// and the failure looks like "installer not found" rather than "you forgot to
// update this path".
const PKG = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
const INSTALLER = path.resolve(`dist/DiskWarden-Setup-${PKG.version}.exe`);
const INSTALL_DIR = path.join(process.env.LOCALAPPDATA, 'Programs', 'DiskWarden');
const EXE = path.join(INSTALL_DIR, 'DiskWarden.exe');
const SETTINGS = path.join(process.env.APPDATA, 'DiskWarden', 'settings.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ps = (cmd) => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' });
  return (r.stdout || '').replace(/\0/g, '').trim();
};

function killRunning() {
  ps('Get-Process DiskWarden,electron -EA SilentlyContinue | Stop-Process -Force');
}

/** Wait until the exe exists and its size stops changing — that is the real
 *  "unpack finished" signal, and it needs no guessed duration. */
async function waitForStableExe(timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  let lastSize = -1;
  let stableFor = 0;
  while (Date.now() < deadline) {
    let size = -1;
    try {
      size = fs.statSync(EXE).size;
    } catch {
      size = -1;
    }
    if (size > 0 && size === lastSize) {
      stableFor += 1;
      if (stableFor >= 3) return size; // ~3s unchanged
    } else {
      stableFor = 0;
    }
    lastSize = size;
    await sleep(1000);
  }
  throw new Error('installer never produced a stable DiskWarden.exe');
}

/** Wait for a process with a real window. */
async function waitForWindow(timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const out = ps(
      "Get-Process DiskWarden -EA SilentlyContinue | Where-Object {$_.MainWindowTitle} | " +
        'ForEach-Object { $_.Id.ToString() + "|" + $_.MainWindowTitle }'
    );
    if (out) return out.split('\n')[0].trim();
    await sleep(2000);
  }
  return null;
}

(async () => {
  if (!fs.existsSync(INSTALLER)) {
    console.error(`installer not found: ${INSTALLER}  (run npm run dist first)`);
    process.exit(1);
  }
  const fresh = process.argv.includes('--fresh');

  console.log(`installer : ${(fs.statSync(INSTALLER).size / 1048576).toFixed(1)} MB`);

  killRunning();
  await sleep(2000);

  if (fresh) {
    try {
      fs.rmSync(SETTINGS, { force: true });
      console.log('settings  : removed (testing first-run defaults)');
    } catch { /* nothing to remove */ }
  }

  // /S returns as soon as the install starts.
  execFileSync(INSTALLER, ['/S'], { stdio: 'inherit' });
  console.log('installer : started');

  const size = await waitForStableExe();
  console.log(`installed : ${(size / 1048576).toFixed(1)} MB at ${EXE}`);

  // The installer starts the app itself. Give it a chance before stepping in,
  // so we do not fight it for the single-instance lock.
  let win = await waitForWindow(45000);
  if (!win) {
    console.log('app       : not up yet, launching explicitly');
    spawnSync('cmd.exe', ['/c', 'start', '', EXE], { stdio: 'ignore' });
    win = await waitForWindow(60000);
  }

  if (!win) {
    console.error('FAILED: no DiskWarden window appeared');
    process.exit(1);
  }
  console.log(`app       : running (${win})`);

  const runningPath = ps(
    'Get-Process DiskWarden -EA SilentlyContinue | Select-Object -First 1 -ExpandProperty Path'
  );
  const fromInstall = runningPath.toLowerCase() === EXE.toLowerCase();
  console.log(`exe path  : ${runningPath}`);
  console.log(`           ${fromInstall ? 'matches the installed copy' : 'NOT the installed copy'}`);

  process.exit(fromInstall ? 0 : 1);
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
