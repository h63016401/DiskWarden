// Verify the arc geometry without a browser. The failure this is really
// checking for: a slice that spans a full turn cannot be drawn as an SVG arc
// (both endpoints coincide and the path collapses to nothing), and a single
// child holding 100% of its parent is ordinary in a filesystem.

const fs = require('fs');
const src = fs.readFileSync('src/renderer/sunburst.js', 'utf8');

// Load it with a fake window so the global assignment works under Node.
const sandbox = { window: {}, document: { createElementNS: () => ({}) }, Math };
const fn = new Function('window', 'document', src + '\nreturn window.Sunburst;');
const S = fn(sandbox.window, sandbox.document);

const TAU = Math.PI * 2;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (!cond) fail += 1;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
};

// A normal quarter slice.
const q = S.arcPath(100, 100, 30, 60, 0, TAU / 4);
check('quarter slice returns a path', typeof q === 'string' && q.startsWith('M'));
check('quarter slice uses large-arc=0', / 0 1 /.test(q));

// Over a half turn must set the large-arc flag, or SVG draws the short way.
const big = S.arcPath(100, 100, 30, 60, 0, TAU * 0.75);
check('three-quarter slice sets large-arc=1', / 1 1 /.test(big));

// The important one: a full turn.
const full = S.arcPath(100, 100, 30, 60, 0, TAU);
check('full turn returns a path', typeof full === 'string' && full.length > 0);
check('full turn drawn as two circles', (full.match(/A /g) || []).length === 2, `arcs=${(full.match(/A /g) || []).length}`);

// Slices too thin to see should be skipped rather than emitted as noise.
check('sub-pixel slice is skipped', S.arcPath(100, 100, 30, 60, 0, 0.0001) === null);
check('zero slice is skipped', S.arcPath(100, 100, 30, 60, 1, 1) === null);

// Colours must stay inside the palette and vary by depth.
const c0 = S.segColor(0, 0, false);
const c1 = S.segColor(1, 0, false);
check('colour is hsl', c0.startsWith('hsl('));
check('depth changes lightness', c0 !== c1, `${c0} vs ${c1}`);

// No NaN anywhere in a path — the classic symptom of bad trig.
const paths = [q, big, full];
check('no NaN in any path', !paths.some((p) => /NaN/.test(p)));

console.log(fail ? `\n${fail} check(s) failed` : '\nsunburst geometry OK');
process.exit(fail ? 1 : 0);
