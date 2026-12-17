'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createUpdates, selectRelease } = require('../src/main/updates');
const bytes = readFileSync(__filename);
const sha512 = createHash('sha512').update(bytes).digest('base64');

function release(v) {
  return {
    tag_name:'v'+v, prerelease:v.includes('-'), draft:false,
    assets:[
      { name:`DiskWarden-Setup-${v}.exe`, state:'uploaded', size:bytes.length,
        digest:'sha256:'+createHash('sha256').update(bytes).digest('hex') },
      { name:'latest.yml', state:'uploaded' },
    ],
  };
}

function fixture(options={}) {
  const next = release('2.0.0');
  const filename = next.assets[0].name;
  const info = { version:'2.0.0', files:[{ url:filename, size:bytes.length, sha512 }], path:filename, sha512 };
  const events=[], installs=[], urls=[];
  const client = Object.assign(new EventEmitter(), {
    checkForUpdates:async()=>({isUpdateAvailable:true, updateInfo:info}),
    downloadUpdate:async()=>{
      client.emit('download-progress',{percent:42});
      return [__filename];
    },
    quitAndInstall:(...args)=>installs.push(args),
  });
  const updater = createUpdates({
    current:'2.0.0-beta.1', installed:true,
    list:async()=>[next], client:url=>{urls.push(url);return client;},
    onStatus:s=>events.push(s), isBusy:()=>false, ...options,
  });
  return {updater, next, info, client, installs, urls, events};
}

test('use semver, ignore drafts and maintain the current channel',()=>{
  const candidates = ['1.2.4','2.0.0-beta.2','2.0.0-beta.10','2.1.0-alpha.1'].map(release);
  candidates.push({...release('4.0.0'),draft:true},{...release('5.0.0'),assets:[]});
  assert.equal(selectRelease('1.2.4',candidates),null);
  assert.equal(selectRelease('2.0.0-beta.1',candidates).version,'2.0.0-beta.10');
  candidates.push(release('2.0.0'));
  assert.equal(selectRelease('2.0.0-beta.10',candidates).version,'2.0.0');
  assert.equal(selectRelease('2.0.1',candidates),null);
});

test('no download without a click, no arbitrary version, only one silent install with relaunch',async()=>{
  let busy=true;
  const f=fixture({isBusy:()=>busy,wait:async()=>{busy=false;}});
  const status=await f.updater.check();
  assert.equal(status.canInstall,true);
  await f.updater.install('../unexpected');
  assert.deepEqual(f.urls,[]);
  await Promise.all([f.updater.install(status.latest),f.updater.install(status.latest)]);
  assert.deepEqual(f.urls,['https://github.com/h63016401/DiskWarden/releases/download/v2.0.0/']);
  assert.equal(f.client.autoDownload,false);
  assert.equal(f.client.autoInstallOnAppQuit,false);
  assert.equal(f.client.allowDowngrade,false);
  assert.ok(f.events.some(e=>e.percent===42));
  assert.ok(f.events.some(e=>e.phase==='waiting'));
  assert.deepEqual(f.installs,[[true,true]]);
  assert.equal(f.updater.status().phase,'restarting');
});

test('older releases without update metadata and unpackaged builds are manual only',async()=>{
  const old=release('2.0.0');
  old.assets.pop();
  for (const f of [fixture({list:async()=>[old]}),fixture({installed:false})]) {
    const status=await f.updater.check();
    assert.equal(status.canInstall,false);
    await f.updater.install(status.latest);
    assert.deepEqual(f.urls,[]);
  }
});

test('reject unexpected files, changed versions, mismatched hashes and download errors',async()=>{
  for (const change of [
    f=>{f.info.files[0].url='https://example.com/another.exe';},
    f=>{f.info.version='2.1.0';},
    f=>{f.info.packages={};},
    f=>{f.info.files[0].sha512='bad';},
    f=>{f.next.assets[0].digest='sha256:'+'0'.repeat(64);},
    f=>{f.client.downloadUpdate=async()=>{throw Error('offline');};},
  ]) {
    const f=fixture();
    change(f);
    const status=await f.updater.check();
    assert.equal((await f.updater.install(status.latest)).phase,'failed');
    assert.deepEqual(f.installs,[]);
  }
});

test('a failed check is recoverable and a failed download can be retried',async()=>{
  let offline=true;
  const f=fixture({list:async()=>{if (offline) throw Error('offline');return [release('2.0.0')];}});
  assert.equal((await f.updater.check()).phase,'error');
  offline=false;
  const status=await f.updater.check();
  const download=f.client.downloadUpdate;
  f.client.downloadUpdate=async()=>[];
  assert.equal((await f.updater.install(status.latest)).phase,'failed');
  f.client.downloadUpdate=download;
  await f.updater.install(status.latest);
  assert.deepEqual(f.installs,[[true,true]]);
});
test('4.x beta and Tauri preview do not replace the stable application or cross product identities',()=>{
  const list=['4.0.0-alpha.1','4.0.0-beta.1','4.0.0-beta.2','5.0.0-beta.1'].map(release);
  assert.equal(selectRelease('3.7.0',list),null);
  list.push(release('4.0.0'));
  assert.equal(selectRelease('4.0.0-beta.1',list,true).version,'4.0.0-beta.2');
  assert.equal(selectRelease('4.0.0-beta.2',list,true),null);
});
