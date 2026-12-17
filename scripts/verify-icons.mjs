// Check the actual icon resources that Windows displays in Explorer, including
// the NSIS installer. Do not assume the two EXEs use the same resource IDs.
import { readFileSync } from 'node:fs';
import { NtExecutable, NtExecutableResource } from 'resedit';
import assert from 'node:assert/strict';

const {version,build}=JSON.parse(readFileSync('package.json','utf8'));
const ico = readFileSync('build/icon.ico');
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
assert.equal(ico.readUInt16LE(4), sizes.length);

function checkIcon(path) {
  const pe = NtExecutable.from(readFileSync(path), { ignoreCert: true });
  const resources = NtExecutableResource.from(pe).entries;
  const group = Buffer.from(resources.find(entry => entry.type === 14).bin);
  const icons = new Map(resources.filter(entry => entry.type === 3)
    .map(entry => [entry.id, Buffer.from(entry.bin)]));
  const byWidth = new Map();
  for (let n = 0; n < group.readUInt16LE(4); n++) {
    const pos = 6 + 14 * n;
    assert.equal(group[pos], group[pos + 1]);
    byWidth.set(group[pos] || 256, icons.get(group.readUInt16LE(pos + 12)));
  }
  for (const [i, size] of sizes.entries()) {
    const pos = 6 + 16 * i;
    assert.equal(ico[pos] || 256, size);
    const offset = ico.readUInt32LE(pos + 12);
    const expected = ico.subarray(offset, offset + ico.readUInt32LE(pos + 8));
    assert.ok(byWidth.get(size)?.equals(expected), `${path} has the wrong ${size}px icon`);
  }
  console.log(`Verified ${sizes.length} embedded icon sizes in ${path}`);
}

const files = process.argv.slice(2);
for (const file of files.length ? files : [
  `dist/win-unpacked/${build.productName}.exe`,
  `dist/DiskWarden-Setup-${version}.exe`,
]) checkIcon(file);
