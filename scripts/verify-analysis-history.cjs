'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {history,volumeId}=require('../src/main/analysis-history');
const {analyze,Cancel,fileStamp}=require('../src/main/analyzer');
async function fixture(t){
  const base=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(base,'dw-analysis-'));
  t.after(async()=>{
    const target=await fs.realpath(dir);
    if(target===dir && path.dirname(target)===base && /^dw-analysis-[\w-]+$/.test(path.basename(target)))
      await fs.rm(target,{recursive:true,force:true,maxRetries:3});
  });
  return dir;
}
test('compare by volume, retain a full baseline across partial snapshots and restore names',async t=>{
  const dir=await fixture(t);
  const sample=(size,partial=false)=>({path:dir,name:'x',size,allocated:size*2,partial,files:2,
    children:[{path:path.join(dir,'y'),name:'y',size,allocated:size*2,partial,files:2,children:[]}]});
  const store=history(dir,dir,'one');
  const first=await store.capture(sample(50));
  await store.rename(first.to,'First');
  const second=await store.capture(sample(65));
  assert.equal(second.diff.total,15);
  assert.equal(second.snapshots[0].name,'First');
  assert.equal(store.compare(first.to,second.to,true).total,30);
  assert.equal(store.compare(second.to,first.to),null);
  for(let i=0;i<14;i++){
    const r=await store.capture(sample(1,true));
    assert.equal(r.diff.total,null);
    assert.equal(r.diff.changes.length,0);
    assert.equal(r.from,second.to);
  }
  const res=await store.capture(sample(70));
  assert.equal(res.snapshots.length,12);
  assert.equal(res.diff.total,5);
  const saved=await history(dir,dir,'one').recall();
  assert.equal(saved.root.size,70);
  assert.equal(saved.saved,true);
  assert.equal((await history(dir,dir,'two').recall()).ok,false);
  assert.equal((await history(dir,dir,'two').capture(sample(91))).diff,null);
  assert.deepEqual(await history(dir,dir,null).capture(sample(80)),{});
});
test('physical size counts a hard link once and paused work can resume or cancel',async t=>{
  const root=await fixture(t);
  const file=path.join(root,'folder','file.bin');
  await fs.mkdir(path.dirname(file));
  await fs.writeFile(file,Buffer.alloc(65537));
  await fs.link(file,path.join(root,'second.bin'));
  const st=await fs.stat(file,{bigint:true});
  assert.equal(await volumeId(root),String(st.dev));
  const cancel=new Cancel(),rows=[];
  cancel.pause(true);
  const pending=analyze(root,{cancel,onProgress:p=>rows.push(p)});
  await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(rows.length,0);
  cancel.pause(false);
  const result=await pending;
  assert.equal(result.root.allocated,Number(st.blocks)*512);
  assert.equal(result.root.size,65537);
  assert.equal(result.root.links,1);
  assert.equal(result.stats.files,1);
  assert.ok(rows.some(p=>p.branch));
  assert.equal(result.largest[0].linked,true);
  assert.equal(result.largest[0].stamp,fileStamp(await fs.lstat(file,{bigint:true})));
  assert.notEqual(result.largest[0].stamp,fileStamp({...st,mtimeNs:st.mtimeNs+1n}));
  assert.deepEqual(result.sizeGroups,[]);
  const stopped=new Cancel();
  stopped.pause(true);
  const abort=analyze(root,{cancel:stopped});
  stopped.cancel();
  assert.equal((await abort).stats.files,0);
});
