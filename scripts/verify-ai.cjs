'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createInventory}=require('../src/main/ai');
const {WIN_TARGETS}=require('../src/main/scanner');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');

async function fixture(t,opts={}) {
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'dw-ai-'));
  t.after(async()=>{
    assert.equal(path.dirname(home),os.tmpdir());
    assert.match(path.basename(home),/^dw-ai-/);
    await fs.rm(home,{recursive:true,force:true});
  });
  const at=p=>path.join(home,p);
  async function write(p,value='abc') {
    await fs.mkdir(path.dirname(at(p)),{recursive:true});
    await fs.writeFile(at(p),value);
    return at(p);
  }
  return {home,at,write,inv:createInventory({home,roaming:at('roaming'),env:{},inUse:async()=>false,...opts})};
}

test('only allowlisted files from the latest scan are removable',async t=>{
  const {write,inv}=await fixture(t);
  const source=await write('roaming/Cursor/GPUCache/data_0');
  const extra=await write('roaming/Cursor/GPUCache/report.txt');
  const session=await write('.codex/sessions/session.jsonl');
  const conf=await write('.claude/settings.json');
  const a=await inv.scan();
  const safe=a.items.find(i=>i.kind==='cache');
  assert.equal(safe.reclaimable,3);
  assert.equal(safe.size,6);
  assert.equal(a.items.length,2);
  assert.equal(a.items.find(i=>i.kind==='history').risk,'protected');
  for(const ids of [[source],[safe.id,safe.id],a.items.map(i=>i.id),[]]) await assert.rejects(inv.clean(a.batch,ids),/stale/);
  const b=await inv.scan();
  await assert.rejects(inv.clean(a.batch,[safe.id]),/stale/);
  const newer=await write('roaming/Cursor/GPUCache/data_1');
  assert.equal((await inv.clean(b.batch,[safe.id]))[0].removed,1);
  await assert.rejects(fs.stat(source));
  for(const file of [newer,extra,session,conf]) assert.equal(await fs.readFile(file,'utf8'),'abc');
  await assert.rejects(inv.clean(b.batch,[safe.id]),/stale/);
  assert.ok(WIN_TARGETS.every(x=>x.group!=='ai'));
});

test('a tray session cannot clean from an old cached result',async t=>{
  let clock=0;
  const {inv,write}=await fixture(t,{now:()=>clock});
  const file=await write('roaming/Cursor/GPUCache/data_0');
  const a=await inv.scan();
  clock=31*60000;
  await assert.rejects(inv.clean(a.batch,[a.items[0].id]),/stale/);
  assert.equal(await fs.readFile(file,'utf8'),'abc');
});

test('in-use, changed, hard-linked, excluded and redirected cache files survive',async t=>{
  let busy=true;
  const {write,at,inv}=await fixture(t,{inUse:async()=>busy});
  const target=await write('roaming/Windsurf/Cache/Cache_Data/data_0');
  const outside=await write('outside/data_0');
  await fs.link(outside,at('roaming/Windsurf/Cache/Cache_Data/data_1'));
  const snapshot=await inv.scan();
  const id=snapshot.items[0].id;
  assert.equal(snapshot.items[0].reclaimable,3);
  assert.equal((await inv.clean(snapshot.batch,[id]))[0].busy,true);
  busy=false;
  const changed=await inv.scan();
  await fs.writeFile(target,'new bytes');
  assert.equal((await inv.clean(changed.batch,[id]))[0].skipped,1);
  assert.equal((await inv.scan({exclude:[at('roaming')]})).items.length,0);
  const swapped=await inv.scan();
  const root=at('roaming/Windsurf/Cache/Cache_Data');
  await fs.rename(root,at('original-cache'));
  await fs.symlink(at('outside'),root,'junction');
  assert.equal((await inv.clean(swapped.batch,[id]))[0].skipped,1);
  assert.equal(await fs.readFile(outside,'utf8'),'abc');
  assert.equal((await inv.scan()).items.length,0);
});

test('model copies require matching hashes, hard links count once, cancellation preserves the prior snapshot',async t=>{
  const {write,inv,at}=await fixture(t);
  const f=await write('.ollama/models/blobs/sha256-'+'f'.repeat(64));
  await write('.lmstudio/models/model.gguf');
  await write('models/other.safetensors','xyz');
  await fs.link(f,at('models/alias.gguf'));
  const a=await inv.scan({models:[at('models')]});
  assert.equal(a.items.reduce((n,i)=>n+i.size,0),9);
  assert.ok(a.items.every(i=>!i.reclaimable));
  const ac=new AbortController();
  ac.abort();
  await assert.rejects(inv.scan({},ac.signal),{name:'AbortError'});
  const {groups}=await inv.duplicates(a.batch,new AbortController().signal);
  assert.equal(groups.find(d=>d.kind==='duplicate').paths.length,2);
  assert.equal(groups.filter(d=>d.kind==='shared').length,1);
  await assert.rejects(inv.clean(a.batch,[a.items[0].id]),/stale/);
});

test('AI storage and overlapping project folders stay protected across cleanup routes',async t=>{
  const {inv,at,write}=await fixture(t);
  const cache=await write('roaming/Cursor/GPUCache/data_0');
  const config={projects:[at('roaming/Cursor/GPUCache')],models:[at('temp/models')]};
  const blocked=inv.protection(config);
  assert.ok(blocked(cache));
  assert.ok(blocked(at('temp'),true));
  assert.ok(blocked(at('.claude/settings.json')));
  assert.ok(!blocked(at('temp/other/example.txt')));
  const a=await inv.scan(config);
  assert.equal(a.items[0].reclaimable,0);
  await assert.rejects(inv.clean(a.batch,[a.items[0].id]),/stale/);
  assert.equal(await fs.readFile(cache,'utf8'),'abc');
});

test('model manifest tags and incomplete downloads cannot increase eligible bytes',async t=>{
  const {inv,write}=await fixture(t);
  await write('.ollama/models/manifests/registry.ollama.ai/library/example/latest');
  await write('.ollama/models/blobs/sha256-'+'c'.repeat(64)+'-partial-2');
  await write('.ollama/models/blobs/sha256-'+'a'.repeat(64));
  const a=await inv.scan();
  const store=a.items.find(i=>i.tool==='Ollama');
  assert.deepEqual(store.tags,['library/example:latest']);
  assert.deepEqual(store.downloads,{files:1,size:3});
  assert.equal(store.weights.length,2);
  assert.equal(a.candidates,0);
  assert.equal(store.reclaimable,0);
});

test('project evidence is opt-in and read-only, including unknown source and missing roots',async t=>{
  const {inv,at,write}=await fixture(t);
  const root=at('project');
  await write('project/playwright-report/index.html');
  await write('project/debug_trial.py');
  await write('project/main.py');
  execFileSync('git',['init','--quiet',root],{windowsHide:true});
  assert.equal((await inv.scan()).items.length,0);
  const cfg={projects:[root,at('missing')]};
  const a=await inv.scan(cfg);
  assert.equal(a.items.length,2);
  assert.ok(a.items.every(i=>i.risk!=='safe'));
  const script=a.items.find(i=>i.git==='untracked');
  assert.equal(script.path,at('project/debug_trial.py'));
  assert.equal(a.errors[0].reason,'unavailable');
  assert.equal((await inv.scan({...cfg,ignored:[script]})).items.length,1);
  const limited=createInventory({home:at('home'),env:{},limit:1});
  assert.equal((await limited.scan(cfg)).truncated,true);
});

test('SQLite transactions and auto-discovered Codex worktrees stay protected',async t=>{
  const {write,inv,at}=await fixture(t);
  for(const suffix of ['','-wal','-shm']) await write('.codex/logs_2.sqlite'+suffix);
  await write('.codex/state_2.sqlite');
  await write('.codex/worktrees/a/demo/.git','gitdir: hidden');
  await write('.codex/worktrees/a/demo/work.txt');
  const a=await inv.scan();
  assert.equal(a.items.filter(i=>i.kind==='sqlite').length,3);
  assert.equal(a.items.find(i=>i.kind==='worktree').size,3);
  assert.ok(a.items.every(i=>i.risk==='protected'));
  await assert.rejects(inv.clean(a.batch,[a.items[0].id]),/stale/);
  assert.equal((await inv.scan({exclude:[at('.codex')]})).items.length,0);
});

test('version references count physical blobs once even across revisions and tags',async t=>{
  const {write,at,inv}=await fixture(t);
  const store='.ollama/models/', hub='.cache/huggingface/hub/models--a--b/snapshots/';
  const digest='a'.repeat(64);
  await write(store+'blobs/sha256-'+digest);
  for (const tag of ['x','y']) await write(store+'manifests/reg/org/model/'+tag,
    JSON.stringify({config:{digest:'sha256:'+digest},layers:[{digest:'../../external'}]}));
  await write(hub+'one/a.bin');
  await write(hub+'two/b.json','1');
  await fs.link(at(hub+'one/a.bin'),at(hub+'two/a.bin'));
  const a=await inv.scan();
  for(const item of a.items){
    assert.equal(item.versionCount,2);
    assert.equal(item.sharedBytes,3);
    assert.equal(item.reclaimable,0);
    assert.equal(item.versions[0].total,item.tool==='Ollama'?3:4);
    assert.equal(item.versions[0].incomplete,item.tool==='Ollama');
  }
  assert.equal(a.items.length,2);
});
