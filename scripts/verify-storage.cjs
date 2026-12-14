'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {forecast,measure,createTracker,cloudRoots}=require('../src/main/storage-watch');
const DAY=86400000,now=100*DAY;
const series=Array.from({length:10},(_,i)=>({at:now-(9-i)*DAY,free:190-i*10,total:250,letter:'C:'}));

test('forecast requires comparable days, rejects stale or resized drives and tolerates an outlier',()=>{
  assert.equal(forecast(series.slice(-3),now),null);
  assert.equal(forecast(series,now+3*DAY),null);
  assert.equal(forecast([...series,{...series.at(-1),total:300}],now),null);
  assert.equal(forecast([...series,{...series.at(-1),letter:'D:'}],now),null);
  assert.equal(forecast(series.map(p=>({...p,free:100})),now).days,null);
  assert.deepEqual(forecast(series.map((p,i)=>i===4?{...p,free:42}:p),now),{rate:10,days:10,samples:10});
  assert.equal(forecast(series.map(p=>({...p,free:0})),now).days,0);
});

async function fixture(t) {
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'dw-watch-'));
  t.after(async()=>{
    assert.equal(path.dirname(base),os.tmpdir());
    assert.match(path.basename(base),/^dw-watch-/);
    await fs.rm(base,{recursive:true,force:true});
  });
  return base;
}
test('track only chosen roots, persist bounded history and reject partial comparisons',async t=>{
  const file=path.join(await fixture(t),'history.json');
  const dir='C:\\example';
  let at=now, row={size:21};
  const opts={file,now:()=>at,scan:async()=>[row]};
  const tracker=createTracker(opts);
  await assert.rejects(tracker.edit('C:\\'));
  await assert.rejects(tracker.edit('\\\\remote\\dir'));
  await tracker.edit(dir);
  at+=DAY; row={partial:true,size:3};
  assert.equal((await tracker.refresh())[0].delta,null);
  at+=DAY; row={size:31};
  assert.equal((await tracker.refresh())[0].delta,10);
  at+=7*DAY; row={size:22};
  const restored=createTracker(opts);
  assert.equal((await restored.refresh())[0].delta,-9);
  await restored.edit(dir,true);
  assert.deepEqual(createTracker(opts).report(),[]);
});

test('OneDrive roots are local, case-insensitive and deduplicated',()=>{
  assert.deepEqual(cloudRoots({OneDrive:'C:\\Cloud',OneDriveConsumer:'c:\\cloud',OneDriveCommercial:'D:\\Team'}),['C:\\Cloud','D:\\Team']);
  assert.deepEqual(cloudRoots({OneDrive:'\\\\network\\folder'}),[]);
});

test('Windows metadata probe skips junctions and marks missing roots', {skip:process.platform!=='win32'}, async t=>{
  const root=await fixture(t);
  const dir=path.join(root,'測量 $x');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir,'example.txt'),'data');
  await fs.symlink(root,path.join(dir,'cycle'),'junction');
  const [ok,missing,tree]=await measure([dir,path.join(root,'missing'),root],true);
  assert.deepEqual(tree.children.map(s=>[s.name,s.local]),[['測量 $x',4]]);
  assert.equal(ok.size,4);
  assert.equal(ok.files,1);
  assert.equal(ok.partial,false);
  assert.equal(missing.partial,true);
});
