// Prepare electron-builder's winCodeSign cache before packaging.
//
// WHY THIS EXISTS
// electron-builder always unpacks winCodeSign (it needs rcedit to stamp the
// exe icon), even for an unsigned Windows-only build. That archive contains
// macOS symlinks, and creating a symlink on Windows needs either Developer
// Mode or SeCreateSymbolicLinkPrivilege. Without it the build dies on:
//
//   ERROR: Cannot create symbolic link : <access denied> ... libcrypto.dylib
//
// which says nothing about the real cause. There is no config flag that skips
// this step. The fix is to populate the cache ourselves with `7za -snl-`,
// which stores the links as ordinary files instead of creating them.
//
// Run: node scripts/prepare-build.mjs   (wired into `npm run dist`)

import { existsSync, mkdirSync, createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { get } from 'node:https';

const VERSION = '2.6.0';
const URL = `https://github.com/electron-userland/electron-builder-binaries/releases/download/winCodeSign-${VERSION}/winCodeSign-${VERSION}.7z`;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// --- Guard: are the native binaries actually there? -------------------------
// npm blocks postinstall scripts unless the exact "name@version" is listed in
// package.json's allowScripts. Our entries pin exact versions while
// devDependencies use ^ranges, so a future minor bump silently un-approves
// them: electron ships with no electron.exe and the build fails far from the
// cause. Say so here instead.
{
  const electronExe = join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
  // Electron 43 fetches its runtime on first use, after npm ci.
  const installElectron = join(root, 'node_modules', 'electron', 'install.js');
  if (!existsSync(electronExe) && existsSync(installElectron)) {
    execFileSync(process.execPath, [installElectron], { stdio: 'inherit' });
  }
  const sharpOk = existsSync(join(root, 'node_modules', 'sharp', 'build', 'Release')) ||
    existsSync(join(root, 'node_modules', '@img'));

  const missing = [];
  if (!existsSync(electronExe)) missing.push('electron (no dist/electron.exe)');
  if (!sharpOk) missing.push('sharp (no compiled binary)');

  if (missing.length) {
    console.error(`\nNative dependencies are not installed: ${missing.join(', ')}`);
    console.error('npm skipped their postinstall scripts, which usually means the');
    console.error('installed version no longer matches a key in allowScripts.\n');
    console.error('Fix with:');
    console.error('  npm install-scripts approve electron');
    console.error('  npm install-scripts approve sharp');
    console.error('  npm rebuild electron sharp\n');
    console.error('Then commit the updated allowScripts block in package.json.\n');
    process.exit(1);
  }
}

const cacheDir = join(
  process.env.LOCALAPPDATA || join(process.env.USERPROFILE || '', 'AppData', 'Local'),
  'electron-builder',
  'Cache',
  'winCodeSign'
);
const destDir = join(cacheDir, `winCodeSign-${VERSION}`);
const archive = join(cacheDir, `winCodeSign-${VERSION}.7z`);
const sevenZip = join(root, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');

// rcedit is what electron-builder actually reaches for; if it is present the
// cache is good and we can leave it alone.
if (existsSync(join(destDir, 'rcedit-x64.exe'))) {
  console.log('winCodeSign cache is ready.');
  process.exit(0);
}

if (!existsSync(sevenZip)) {
  // Current electron-builder no longer installs the legacy 7zip-bin module.
  console.log('Using electron-builder’s built-in tools.');
  process.exit(0);
}

function download(url, to, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('too many redirects'));
    get(url, { headers: { 'User-Agent': 'diskwarden-build' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(download(res.headers.location, to, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const f = createWriteStream(to);
      res.pipe(f);
      f.on('finish', () => f.close(resolve));
      f.on('error', reject);
    }).on('error', reject);
  });
}

console.log('Preparing winCodeSign cache (works around the symlink privilege error)...');
mkdirSync(destDir, { recursive: true });

if (!existsSync(archive)) {
  console.log(`  downloading ${URL}`);
  await download(URL, archive);
}

// -snl- : store symbolic links as plain files rather than creating them.
console.log('  extracting with -snl-');
execFileSync(sevenZip, ['x', '-bd', '-y', '-snl-', archive, `-o${destDir}`], { stdio: 'pipe' });

if (!existsSync(join(destDir, 'rcedit-x64.exe'))) {
  console.error('Extraction finished but rcedit-x64.exe is missing — cache may be corrupt.');
  await rm(destDir, { recursive: true, force: true });
  process.exit(1);
}

console.log('winCodeSign cache is ready.');
