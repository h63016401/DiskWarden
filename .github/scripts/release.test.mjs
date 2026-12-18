import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, metadata, releaseArgs, sha256, verifyAssets } from './release.mjs';

const beta = metadata('2.0.0-beta.1');
const stable = metadata('2.0.0');
const responses = overrides => async (path, optional) => {
  const routes = {
    'commits/main': { sha: 'current' },
    'releases/latest': { tag_name: 'v1.2.4' },
    ...overrides,
  };
  if (path in routes) return routes[path];
  if (optional) return null;
  throw new Error(`Unexpected API route ${path}`);
};

test('stable and beta releases use distinct channels and the exact commit', async () => {
  for (const meta of [stable, beta]) {
    assert.equal(await decide(meta, 'current', responses()), null);
    const args = releaseArgs(meta, 'example/repo', 'current', 'checksum');
    const notes = args[args.indexOf('--notes') + 1];
    assert.ok(notes.includes(`SHA-256 (${meta.filename})`));
    assert.ok(notes.endsWith('    checksum'));
    assert.equal(notes.includes('DiskWarden 2.0.0 正式版'), meta === stable);
    assert.equal(args[args.indexOf('--target') + 1], 'current');
    assert.equal(args.includes('--prerelease'), meta === beta);
    assert.equal(args.includes('--latest=false'), meta === beta);
    assert.equal(args.includes('--latest'), meta === stable);
    assert.ok(args.includes(`release/DiskWarden-Setup-${meta.version}.exe`));
    assert.ok(args.includes(`release/DiskWarden-Setup-${meta.version}.exe.sha256`));
    assert.ok(args.includes('release/latest.yml'));
    assert.ok(args.includes(`release/${meta.filename}.blockmap`));
  }
});

test('2.1.0 upgrades stable 2.0.0 with bilingual instructions and release metadata', async () => {
  const current = metadata('2.1.0');
  assert.equal(await decide(current, 'current', responses({ 'releases/latest': { tag_name:'v2.0.0' } })), null);
  const args = releaseArgs(current, 'example/repo', 'current', 'checksum');
  const notes = args[args.indexOf('--notes') + 1];
  assert.match(notes, /DiskWarden 2\.1\.0 正式版/);
  assert.match(notes, /Update & restart/);
  assert.ok(args.includes('--latest'));
});

test('2.2.0 upgrades 2.1.0 and explains the force removal limits in both languages', async () => {
  const current = metadata('2.2.0');
  assert.equal(await decide(current, 'current', responses({ 'releases/latest': { tag_name:'v2.1.0' } })), null);
  const args = releaseArgs(current, 'example/repo', 'current', 'checksum');
  const notes = args[args.indexOf('--notes') + 1];
  for (const phrase of ['DiskWarden 2.2.0 正式版','強制移除','殘留掃描','Force remove','Scan leftovers',
    'Update & restart',current.filename,'v2.2.0/README.zh-TW.md','v2.2.0/README.md']) assert.ok(notes.includes(phrase));
  assert.ok(args.includes('--latest'));
});

test('2.3.0 documents quarantine, icons and Docker estimates on the stable channel', async () => {
  const current=metadata('2.3.0');
  assert.equal(await decide(current,'current',responses({'releases/latest':{tag_name:'v2.2.0'}})),null);
  const args=releaseArgs(current,'example/repo','current','checksum');
  const notes=args[args.indexOf('--notes')+1];
  for (const term of [current.filename,'DiskWarden 2.3.0 正式版','還原中心','應用程式圖示','Docker',
    'Batch uninstall','Orphan scan','Update & restart','Recovery','v2.3.0/README.zh-TW.md','v2.3.0/README.md']) {
    assert.ok(notes.includes(term),term);
  }
  assert.ok(args.includes('--latest'));
});

test('repeated builds preserve published files, stale builds cannot publish', async () => {
  const get = responses({ 'releases/tags/v2.0.0': { draft: false } });
  assert.match(await decide(stable, 'current', get), /already published/);
  assert.match(await decide(stable, 'old', get), /superseded/);
});

test('drafts and tags from other commits block publication', async () => {
  const draft = responses({ 'releases/tags/v2.0.0': { draft: true } });
  await assert.rejects(decide(stable, 'current', draft), /draft/);
  const tagged = sha => responses({
    'git/ref/tags/v2.0.0': { ref: 'refs/tags/v2.0.0' },
    'commits/refs/tags/v2.0.0': { sha },
  });
  await assert.rejects(decide(stable, 'current', tagged('old')), /another commit/);
  assert.equal(await decide(stable, 'current', tagged('current')), null);
});

test('reject malformed versions, downgrades and prereleases of a stable build', async () => {
  for (const v of ['v2.0.1', '1.0', '1.0.0-01', '01.0.0', '../foo', '90000.0.1']) {
    assert.throws(() => metadata(v));
  }
  for (const v of ['1.0.0', '1.2.4-beta.2']) {
    await assert.rejects(decide(metadata(v), 'current', responses()), /newer/);
  }
  assert.equal(await decide(metadata('1.2.10'), 'current', responses()), null);
});

test('verify installer bytes, exact checksum name and checksum file digest', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, beta.filename);
  const data = 'fixture';
  const checksum = `${sha256(data)}  ${beta.filename}\n`;
  writeFileSync(file, data);
  writeFileSync(file + '.blockmap', 'map');
  writeFileSync(join(dir, 'latest.yml'), 'metadata');
  writeFileSync(file + '.sha256', checksum);
  assert.equal(verifyAssets(beta, dir)[beta.filename + '.sha256'], sha256(checksum));
  writeFileSync(file, 'changed');
  assert.throws(() => verifyAssets(beta, dir), /mismatch/);
  writeFileSync(file, data);
  writeFileSync(file + '.sha256', checksum.replace(beta.filename, 'another.exe'));
  assert.throws(() => verifyAssets(beta, dir), /mismatch/);
});

test('2.4 through 3.0 include both upgrade guides and corresponding screenshots',()=>{
  for (const [version,shots] of [
    ['2.4.0',['models']], ['2.5.0',['watch']], ['2.6.0',['developer','projects']],
    ['3.0.0',['overview','search','preferences','report']],
  ]) {
    const meta=metadata(version);
    const notes=readFileSync(join(import.meta.dirname,'notes',meta.tag+'.md'),'utf8');
    for(const token of [meta.filename,'更新並重新啟動','Update & restart',meta.tag+'/README.zh-TW.md',meta.tag+'/README.md']) {
      assert.ok(notes.includes(token),token);
    }
    for (const lang of ['', 'en']) for (const name of shots) {
      const file=join('docs','img',lang,name+'.png');
      assert.ok(existsSync(file),file);
    }
  }
  for(const file of ['README.md','README.zh-TW.md']){
    const text=readFileSync(file,'utf8');
    for(const [,image] of text.matchAll(/\((docs\/img\/[^)]+)\)/g)) assert.ok(existsSync(image),image);
  }
});

test('4.x beta is isolated from stable and carries both UI guides',()=>{
  const pkg=JSON.parse(readFileSync('package.json','utf8'));
  const meta=metadata(pkg.version);
  if(!pkg.version.startsWith('4.') || !meta.prerelease) return;
  assert.equal(pkg.build.appId,'com.chihhao.diskwarden.beta');
  assert.equal(pkg.build.productName,'DiskWarden Beta');
  assert.equal(pkg.build.nsis.shortcutName,'DiskWarden Beta');
  const args=releaseArgs(meta,'owner/project','test','checksum');
  assert.ok(args.includes('--prerelease') && args.includes('--latest=false') && !args.includes('--latest'));
  const text=args[args.indexOf('--notes')+1];
  for(const token of ['Tauri',meta.filename,'README.zh-TW.md','README.md','WebView2'])assert.ok(text.includes(token));
});

test('the Electron bridge retains 3.x names and preview exposes exactly the audited local capabilities',()=>{
  const table=readFileSync('docs/roadmap/rust-ipc.zh-TW.md','utf8').split(/^## /m);
  for(const [section,src,type] of [[1,'preload','invoke'],[2,'preload','on'],[3,'tray','all']]){
    const code=readFileSync('src/preload/'+src+'.js','utf8');
    const actual=[...code.matchAll(/ipcRenderer\.(invoke|on|send)\(['"]([^'"]+)/g)]
      .filter(m=>type==='all'||type===m[1]).map(m=>m[2]);
    const expected=[...table[section].matchAll(/\x60([^\x60]+)\x60/g)].map(m=>m[1]);
    if(section===1)expected.push('profile:audit','preview:open');
    assert.deepEqual(actual.sort(),expected.sort());
  }
  const caps=JSON.parse(readFileSync('desktop/capabilities/main.json','utf8'));
  assert.equal(caps.remote,undefined);
  assert.deepEqual(caps.windows,['main']);
  assert.deepEqual(caps.permissions.slice().sort(),['inventory','choose','drives','start','control','tree','duplicates','initial','reveal','ready','to-tray'].map(s=>'allow-'+s).sort());
});
