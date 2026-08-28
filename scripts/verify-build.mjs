// Compare the installed DiskWarden against a fresh build.
//
// Byte-level hashes of app.asar always differ between builds because PNG
// encoders do not emit identical bytes twice. That is noise. What matters is
// whether the runtime code differs — so this compares extracted contents and
// decodes images to raw pixels before calling them different.
//
// Run: node scripts/verify-build.mjs

import { mkdtempSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { tmpdir } from 'node:os';

const installed = join(
  process.env.LOCALAPPDATA || '',
  'Programs', 'DiskWarden', 'resources', 'app.asar'
);
const built = join(process.cwd(), 'dist', 'win-unpacked', 'resources', 'app.asar');

for (const [label, p] of [['installed', installed], ['built', built]]) {
  if (!existsSync(p)) {
    console.error(`No ${label} app.asar at ${p}`);
    process.exit(1);
  }
}

const work = mkdtempSync(join(tmpdir(), 'dw-verify-'));
const a = join(work, 'installed');
const b = join(work, 'built');

// Use asar's Node API: Node refuses to spawn .cmd shims on Windows (EINVAL).
const { default: asar } = await import('@electron/asar');
asar.extractAll(installed, a);
asar.extractAll(built, b);

const walk = (root, base = root, out = []) => {
  for (const e of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else out.push(relative(base, full).replace(/\\/g, '/'));
  }
  return out;
};

const filesA = new Set(walk(a));
const filesB = new Set(walk(b));
const onlyA = [...filesA].filter((f) => !filesB.has(f));
const onlyB = [...filesB].filter((f) => !filesA.has(f));

const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.webp', '.ico']);
const codeDiffs = [];
const imageDiffs = [];
const cosmetic = [];

let sharp = null;
try { sharp = (await import('sharp')).default; } catch { /* optional */ }

for (const f of [...filesA].filter((x) => filesB.has(x))) {
  const ba = readFileSync(join(a, f));
  const bb = readFileSync(join(b, f));
  if (ba.equals(bb)) continue;

  if (IMAGE.has(extname(f).toLowerCase()) && sharp) {
    try {
      const [ra, rb] = await Promise.all([
        sharp(join(a, f)).raw().toBuffer(),
        sharp(join(b, f)).raw().toBuffer(),
      ]);
      // Identical pixels, different bytes = encoder noise, not a real change.
      (ra.equals(rb) ? cosmetic : imageDiffs).push(f);
      continue;
    } catch { /* fall through to a byte diff */ }
  }
  codeDiffs.push(f);
}

console.log(`installed : ${installed}`);
console.log(`built     : ${built}\n`);

const line = (label, arr) =>
  console.log(`${label.padEnd(22)} ${arr.length}${arr.length ? `  ${arr.slice(0, 8).join(', ')}${arr.length > 8 ? ' …' : ''}` : ''}`);

line('only in installed', onlyA);
line('only in built', onlyB);
line('code/content differs', codeDiffs);
line('images differ (pixels)', imageDiffs);
line('images differ (bytes)', cosmetic);

rmSync(work, { recursive: true, force: true });

const real = onlyA.length + onlyB.length + codeDiffs.length + imageDiffs.length;
console.log(
  real === 0
    ? '\nThe installed build is functionally identical to this build.'
    : `\n${real} real difference(s): reinstall to pick up this build.`
);
process.exit(real === 0 ? 0 : 1);
