// Regression: the analyser must report a .asar archive at its real size.
//
// Electron patches fs so an archive looks like a directory, and in that mode
// stat() returns size 0. Measured on this project: app.asar read as 0 bytes
// with the shim and 167,458 without. Every Electron app a user has installed
// ships one, so the shim silently under-reports all of them — and nothing
// about the UI would look wrong while it happened.
//
// Run under Electron, not plain Node: without the shim there is no bug to
// catch and the test would pass while proving nothing.

const { app } = require('electron');
const path = require('path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'dist', 'win-unpacked', 'resources');

app.whenReady().then(async () => {
  let fail = 0;
  const check = (name, cond, extra = '') => {
    console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
    if (!cond) fail += 1;
  };

  if (!fs.existsSync(RES)) {
    console.log('  skip  no dist/win-unpacked — run `npm run dist` first');
    app.exit(0);
    return;
  }

  const asar = path.join(RES, 'app.asar');

  // Ground truth, with archives treated as plain files.
  const had = process.noAsar;
  process.noAsar = true;
  const realSize = fs.statSync(asar).size;
  process.noAsar = had;

  // What the shim claims, for contrast.
  const shimSize = fs.statSync(asar).size;

  console.log(`  app.asar real=${realSize}  shim=${shimSize}`);
  check('archive is non-empty on disk', realSize > 0, `${realSize} bytes`);

  const analyzer = require('../src/main/analyzer');
  const r = await analyzer.analyze(RES, { depth: 2 });

  // The analyser must see the real bytes regardless of what the shim says.
  check(
    'analyser counts the archive at full size',
    r.stats.bytes >= realSize,
    `counted ${r.stats.bytes}, archive alone is ${realSize}`
  );

  const inLargest = r.largest.find((f) => f.path.toLowerCase().endsWith('app.asar'));
  check('archive appears in largest files', !!inLargest);
  if (inLargest) {
    check('…at its real size', inLargest.size === realSize, `${inLargest.size} vs ${realSize}`);
  }

  // And the shim must be back on afterwards, or the app cannot read its own
  // resources from inside the archive.
  check('noAsar restored after the walk', process.noAsar === had, String(process.noAsar));

  console.log(fail ? `\n${fail} check(s) failed` : '\nasar sizing OK');
  app.exit(fail ? 1 : 0);
});
