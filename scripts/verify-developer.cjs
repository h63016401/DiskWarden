'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {policy,pruneArgs,parseUpgrades,updateManager}=require('../src/main/developer-tools');
const {analyze}=require('../src/main/analyzer');
const list=[
  '名稱             識別碼              版本       可用',
  '-----------------------------------------------------',
  '程式 A           Example.App         1.0       2.0',
  'DiskWarden       Demo.DiskWarden     2.0       3.0',
  'Truncated        Test.X…             1.0       2.0',
  'Unsafe           T.Shell             1.0       --all',
  '1 upgrade available.',
].join('\r\n');

test('Docker retention uses fixed arguments for both batch paths',()=>{
  const base=['builder','prune','-a','-f'];
  assert.deepEqual(pruneArgs('all'),base);
  assert.deepEqual(pruneArgs('week'),[...base,'--filter','until=168h']);
  assert.deepEqual(pruneArgs('month'),[...base,'--filter','until=720h']);
  assert.deepEqual(pruneArgs('keep'),[...base,'--keep-storage','10GB']);
  for (const p of ['__proto__','all --force','constructor',null]) assert.equal(policy(p),'week');
});
test('WinGet requires exact unambiguous IDs, a confirmed snapshot and a second version check',async()=>{
  assert.deepEqual(parseUpgrades(list),[{name:'程式 A',id:'Example.App',current:'1.0',available:'2.0'}]);
  const calls=[];
  let accept=false,stdout=list;
  const request=updateManager({execute:async(_bin,args)=>{calls.push(args);return {stdout};},confirm:async()=>accept});
  assert.equal((await request('Example.App')).status,'stale');
  await request();
  assert.equal((await request('Example.App')).status,'cancel');
  assert.equal((await request('Example.Other')).status,'stale');
  accept=true;stdout=list.replace('2.0','3.0');
  assert.equal((await request('Example.App')).status,'stale');
  assert.ok(!calls.some(a=>a.includes('--id')));
  await request();
  assert.equal((await request('Example.App')).status,'done');
  assert.deepEqual(calls.at(-1),['upgrade','--id','Example.App','--exact','--version','3.0','--source','winget','--disable-interactivity']);
  assert.equal((await request('Example.App')).status,'stale');
});
test('expired and missing WinGet installations do not invoke an upgrade',async()=>{
  let at=0;
  const request=updateManager({now:()=>at,execute:async()=>({stdout:list}),confirm:async()=>true});
  await request();
  at=600000;
  assert.equal((await request('Example.App')).status,'stale');
  assert.equal((await updateManager({execute:async()=>({failed:true,code:1})})()).status,'failed');
});
test('project age includes recently touched descendants and nested repositories stay locked',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dw-projects-'));
  t.after(async()=>{
    assert.equal(path.dirname(root),os.tmpdir());
    assert.match(path.basename(root),/^dw-projects-/);
    await fs.rm(root,{recursive:true,force:true});
  });
  const dir=path.join(root,'node_modules');
  await fs.mkdir(path.join(dir,'example'),{recursive:true});
  await fs.writeFile(path.join(dir,'example','file.js'),'x');
  await fs.utimes(dir,new Date(0),new Date(0));
  const [row]=(await analyze(root)).projects;
  assert.ok(Date.now()-row.mtime<60000 && row.stamp && !row.protected);
  await fs.mkdir(path.join(dir,'example','.git'));
  assert.ok((await analyze(root)).projects[0].protected);
});
