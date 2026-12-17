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
const os = require('node:os');
const fs = require('node:fs');
const net = require('node:net');

const [, , portArg, script, ...rest] = process.argv;
if (!portArg || !script) {
  console.error('usage: node scripts/with-app.cjs <port> <script> [args…]');
  process.exit(2);
}
const PORT = Number(portArg);
const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Never attach to an existing CDP session, or stop another Electron app.
function checkPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => server.close(resolve));
  });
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
  await checkPort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-verify-'));
  if (path.basename(script)==='verify-overview.mjs') {
    fs.writeFileSync(path.join(profile,'cleans.json'),JSON.stringify([{
      schema:2,at:Date.now()-60000,source:'manual',items:2,skippedFiles:5,freed:1024**2
    }]));
  }
  if (path.basename(script)==='verify-analyze.mjs') {
    const fixture=path.join(profile,'project-example');
    for(const name of ['node_modules/sample/package.json','.venv/.git/config']){
      const p=path.join(fixture,name);
      fs.mkdirSync(path.dirname(p),{recursive:true});
      fs.writeFileSync(p,'{}');
    }
    const at=Date.now()-86400000;
    fs.writeFileSync(path.join(profile,'history.json'),JSON.stringify([{at,free:1024},{at:at+3600000,free:2048}]));
  }
  if (path.basename(script)==='verify-desktop.mjs') {
    const fixture=path.join(profile,'fixture');
    for (const [file,content] of Object.entries({
      'roaming/Cursor/GPUCache/data_0':'test cache',
      'roaming/Cursor/GPUCache/keep.md':'important',
      'roaming/Cursor/logs/example.log':'review',
      'roaming/Windsurf/Code Cache/js/index':'test index',
      '.codex/sessions/example.jsonl':'protected',
      '.lmstudio/models/demo-a/example.gguf':'same weights',
      '.lmstudio/models/demo-b/example.gguf':'same weights',
      'demo/playwright-report/screenshots/sample.png':'test',
      'demo/temp_debug.py':'script',
      'Programs/Sample Studio/Sample.exe':'fixture',
      'Programs/Portable Demo/Tool.exe':'unregistered',
      'Programs/Sample Studio/Uninstall.exe':'dummy',
      'roaming/Sample Studio/config.json':'{}',
    })) {
      const p=path.join(fixture,file);
      fs.mkdirSync(path.dirname(p),{recursive:true});
      fs.writeFileSync(p,content);
    }
    const old=new Date(Date.now()-10*86400000);
    const cache=path.join(fixture,'roaming/Cursor/GPUCache');
    fs.truncateSync(path.join(cache,'data_0'),12*1024**2);
    for (const name of ['data_0','keep.md']) fs.utimesSync(path.join(cache,name),old,old);
    fs.writeFileSync(path.join(profile,'growth.json'),JSON.stringify({
      ai:[{at:Date.now()-6*3600000,values:{Cursor:100,Windsurf:0}}]
    }));
    fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({
      language:'zh-TW',theme:'dark',notifyGrowthGB:2,ai:{projects:[path.join(fixture,'demo')]},
    }));
    fs.writeFileSync(path.join(profile,'history.json'),JSON.stringify(
      Array.from({length:28},(_,i)=>({at:Date.now()-(28-i)*86400000,
        free:Math.floor((135+i*1.8+10*Math.sin(i/3)+i%3*4)*2**30),sources:{dev:450,windows:0,docker:0}}))));
  }
  const env = { ...process.env, DW_TEST_PROFILE: profile, DW_CDP_PORT: String(PORT) };
  if (path.basename(script)==='verify-desktop.mjs') env.DW_TEST_TRAY='1';
  delete env.ELECTRON_RUN_AS_NODE;

  // detached + ignored stdio: the child owns its own lifetime and this process
  // is never blocked waiting for a window to close.
  const entry=rest.includes('--built')?path.join(ROOT,'dist','win-unpacked','resources','app.asar'):'.';
  const child = spawn(ELECTRON, [entry, `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    env,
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
    if (path.dirname(profile) === os.tmpdir() && path.basename(profile).startsWith('dw-verify-')) {
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); }
      catch (err) { console.warn('Test profile still in use:', err.message); }
    }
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
      env,
    });
    code = r.status ?? 1;
  } finally {
    teardown();
  }

  process.exit(code);
})();
