import asar from '@electron/asar';
import { load } from 'js-yaml';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { metadata, sha256 } from './release.mjs';

const pkg=JSON.parse(readFileSync('package.json','utf8'));
const meta=metadata(pkg.version);
const isolated=pkg.build.appId==='com.chihhao.diskwarden.beta' || pkg.build.productName==='DiskWarden Beta';
if (isolated && !/^4\.\d+\.\d+-beta\.\d+$/.test(pkg.version)) throw Error('Beta product must stay on the isolated 4.x beta channel');
const updateConfig=load(readFileSync(join('dist','win-unpacked','resources','app-update.yml'),'utf8'));
if(isolated && updateConfig.updaterCacheDirName!=='diskwarden-beta-updater') throw Error('Beta must not share the stable updater cache');
const archive = join('dist', 'win-unpacked', 'resources', 'app.asar');
const packaged = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'));
if (packaged.version !== meta.version) throw new Error('Wrong version inside app.asar');
for (const root of ['src', 'assets']) {
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith('.map')) continue;
    const file = join(entry.parentPath, entry.name);
    if (!asar.extractFile(archive, file).equals(readFileSync(file))) {
      throw new Error(`Packaged content differs from source: ${file}`);
    }
  }
}

const nativeName='diskwarden-native.exe';
const helper=readFileSync(join('native','target','release',nativeName));
if(!helper.equals(readFileSync(join('dist','win-unpacked','resources',nativeName)))) throw Error('Native helper mismatch');
const preview='diskwarden-preview.exe';
if(!readFileSync(join('dist','preview-bin',preview)).equals(readFileSync(join('dist','win-unpacked','resources','preview',preview)))) throw Error('Preview executable mismatch');
const installer = join('dist', meta.filename);
const bytes = readFileSync(installer);
if (bytes.toString('ascii', 0, 2) !== 'MZ' || bytes.readUInt32LE(bytes.readUInt32LE(60)) !== 0x4550) {
  throw new Error('Expected a Windows PE installer');
}
const hash = sha256(bytes);
// Each GitHub release has its own, version-pinned latest.yml.
const manifest = readFileSync(join('dist', 'latest.yml'));
const info = load(manifest.toString('utf8'));
const sha512 = createHash('sha512').update(bytes).digest('base64');
if (info.version !== meta.version || info.path !== meta.filename || info.sha512 !== sha512 ||
    info.files?.length !== 1 || info.files[0].url !== meta.filename ||
    info.files[0].size !== bytes.length || info.files[0].sha512 !== sha512) {
  throw new Error('Update metadata does not match the installer');
}
const staging = join('dist', 'release');
mkdirSync(staging, { recursive: true });
copyFileSync(installer, join(staging, meta.filename));
copyFileSync(installer + '.blockmap', join(staging, meta.filename + '.blockmap'));
writeFileSync(join(staging, 'latest.yml'), manifest);
writeFileSync(join(staging, meta.filename + '.sha256'), `${hash}  ${meta.filename}\n`);
console.log(`Verified ${meta.filename} (${bytes.length} bytes) · SHA-256 ${hash}`);
