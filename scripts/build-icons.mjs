// Renders assets/icon.svg into every raster size the app and installer need.
// Run: node scripts/build-icons.mjs
import sharp from 'sharp';
import pngToIco from 'png-to-ico';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const svg = await readFile(join(root, 'assets', 'icon.svg'));
const compact = await readFile(join(root, 'assets', 'icon-compact.svg'), 'utf8');
const outDir = join(root, 'build');
await mkdir(outDir, { recursive: true });

// .ico needs these exact sizes; 256 is what Explorer shows at large-icon view.
const icoSizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const raster = (image, size) => sharp(image, { density: 288 }).resize(size, size).png().toBuffer();
const pngs = [];
for (const size of icoSizes) {
  const buf = await raster(size <= 32 ? Buffer.from(compact) : svg, size);
  const p = join(outDir, `icon-${size}.png`);
  await writeFile(p, buf);
  if (size === 256) await writeFile(join(root, 'assets', 'app-256.png'), buf);
  pngs.push(p);
}
await writeFile(join(outDir, 'icon.ico'), await pngToIco(pngs));

await writeFile(join(outDir, 'icon.png'), await raster(svg, 512));

// At tray size use the same four folds for all capacity levels. Keep the
// alternating light/dark edges, so the silhouette is legible in every palette.
const colors = ['#50fbe0','#10bde7','#164fe1','#21a9ff','#294ade','#8074ff','#5120c4','#803cff','#cd65ff','#ffb878'];
for (const [state, palette] of Object.entries({
  '': colors,
  'warn-': ['#ffdf67','#ffad23','#bb5506','#ffcc46','#c25600','#ffbd27','#b74400','#f07807','#ffb724','#fff096'],
  'crit-': ['#ff9991','#ff4556','#be0b37','#ff5f67','#ac0032','#ff7078','#b00d3c','#e21b41','#ff5061','#ffaca1'],
})) {
  const tinted = Buffer.from(colors.reduce((s, color, i) => s.replaceAll(color, palette[i]), compact));
  for (const size of [16, 32]) {
    await writeFile(join(root, 'assets', `tray-${state}${size}.png`), await raster(tinted, size));
  }
}

console.log('icons written to build/ and assets/');
