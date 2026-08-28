// Renders assets/icon.svg into every raster size the app and installer need.
// Run: node scripts/build-icons.mjs
import sharp from 'sharp';
import pngToIco from 'png-to-ico';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const svg = await readFile(join(root, 'assets', 'icon.svg'));
const outDir = join(root, 'build');
await mkdir(outDir, { recursive: true });

// .ico needs these exact sizes; 256 is what Explorer shows at large-icon view.
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = [];
for (const size of icoSizes) {
  const buf = await sharp(svg, { density: 384 }).resize(size, size).png().toBuffer();
  const p = join(outDir, `icon-${size}.png`);
  await writeFile(p, buf);
  pngs.push(p);
}
await writeFile(join(outDir, 'icon.ico'), await pngToIco(pngs));

// electron-builder wants a 512 master; the tray needs small flat variants.
await sharp(svg, { density: 512 }).resize(512, 512).png().toFile(join(outDir, 'icon.png'));
for (const size of [16, 32]) {
  await sharp(svg, { density: 384 }).resize(size, size).png()
    .toFile(join(root, 'assets', `tray-${size}.png`));
}

console.log('icons written to build/ and assets/');
