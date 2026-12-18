'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const scanner=require('../src/main/scanner');
const cleaner=require('../src/main/cleaner');
const review=require('../src/main/review');
const files=require('../src/main/scanned-files');
const {draft}=require('../src/main/diagnostic');

async function fixture(t){
  const tmp=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(tmp,'dw-scoped-'));
  const old=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=root;
  t.after(async()=>{
    if(old===undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA=old;
    const dir=await fs.realpath(root);
    if(dir===root && path.dirname(dir)===tmp && /^dw-scoped-[\w-]+$/.test(path.basename(dir)))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const spec=id=>scanner.WIN_TARGETS.find(x=>x.id===id);
  const folder=id=>{
    const target=spec(id);
    const dir=require('../src/main/util').expand(target.dir||target.dirs[0]);
    assert.ok(dir.startsWith(root+path.sep));
    return dir;
  };
  const write=async(id,name,text='1234')=>{
    const file=path.join(folder(id),name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,text);
    return file;
  };
  const measure=(id,options)=>scanner.measureTarget(spec(id),options);
  return {root,write,measure,folder};
}
function config(items,extra={}){
  const when=Date.now();
  return {previous:{when,items},ids:items.map(t=>t.id),proof:{when,retention:'all'},retention:'all',
    compact:false,filter:r=>r,scanner,reason:()=>null,...extra};
}
const windows={skip:process.platform!=='win32'};
test('a changing Chrome cache does not block the shader cache or delete new files',windows,async t=>{
  const {write,measure}=await fixture(t);
  const gpu=await write('win.shadercache','sub/gpu.bin');
  const chrome=await write('browser.chrome','cache-1');
  const changed=await write('browser.chrome','cache-2');
  const missing=await write('browser.chrome','cache-3');
  const items=await Promise.all(['win.shadercache','browser.chrome'].map(id=>measure(id)));
  assert.ok(items.every(i=>i.fileReview && files.has(i)));
  assert.ok(!JSON.stringify(items).includes('cache-1'));
  await fs.unlink(changed);
  await fs.writeFile(changed,'abcd');
  await fs.unlink(missing);
  const added=await write('browser.chrome','cache-4');
  const {chosen,skipped}=await review.validate(config(items));
  assert.deepEqual(skipped,[]);
  assert.equal(chosen.length,2);
  const batch=await cleaner.runBatch(chosen);
  assert.equal(batch.freed,8);
  assert.ok(batch.results.every(row=>row.engine==='rust'));
  assert.equal(batch.results[1].noteVars.changed,2);
  for(const file of [gpu,chrome]) await assert.rejects(fs.access(file),{code:'ENOENT'});
  assert.equal(await fs.readFile(changed,'utf8'),'abcd');
  assert.equal(await fs.readFile(added,'utf8'),'1234');
  assert.equal((await cleaner.runItem(items[0])).ok,false);
  assert.equal((await cleaner.runItem({...items[1]})).ok,false);
});
test('incomplete target cannot be cleaned until measured in full',windows,async t=>{
  const {write,measure}=await fixture(t);
  const file=await write('win.temp.user','first');
  await write('win.temp.user','second');
  const partial=await measure('win.temp.user',{maxEntries:1});
  assert.ok(partial.partial && !files.has(partial));
  assert.equal((await review.validate(config([partial]))).reason,'partial');
  assert.equal((await cleaner.runItem(partial)).ok,false);
  const deep=await review.measureDeep(scanner,partial.id);
  assert.ok(deep.deep && !deep.partial && files.has(deep));
  assert.equal(deep.files,2);
  assert.equal((await fs.readFile(file)).length,4);
  const plan=config([deep]);
  plan.previous.revision=1;
  assert.equal((await review.validate(plan)).reason,'replaced');
  plan.proof.revision=1;
  assert.equal((await review.validate(plan)).chosen.length,1);
});
test('links, late redirects, locked files and other Explorer databases survive',windows,async t=>{
  const {write,measure,folder,root}=await fixture(t);
  const id='win.temp.user';
  const file=await write(id,'sub/first');
  await write(id,'busy');
  const other=await write(id,'linked');
  await fs.link(other,path.join(root,'alias'));
  const item=await measure(id);
  assert.equal(item.files,2);
  const outside=path.join(root,'outside');
  await fs.rename(path.dirname(file),outside);
  await fs.symlink(outside,path.dirname(file),'junction');
  const unlink=fs.unlink;
  t.mock.method(fs,'unlink',async p=>{
    if(p===path.join(folder(id),'busy')) throw Object.assign(Error('busy'),{code:'EBUSY'});
    return unlink(p);
  });
  const result=await cleaner.runItem(item);
  assert.equal(result.noteVars.changed,1);
  assert.equal(result.noteVars.locked,1);
  assert.equal(result.freed,0);
  assert.equal((await fs.readFile(file)).length,4);
  assert.equal((await fs.readFile(other)).length,4);
  const database=await write('win.thumbs','user.db');
  const thumb=await write('win.thumbs','thumbcache_32.db');
  const thumbs=await measure('win.thumbs');
  assert.equal((await cleaner.runItem(thumbs)).freed,4);
  await assert.rejects(fs.access(thumb));
  assert.equal((await fs.readFile(database)).length,4);
});
test('strict targets fail individually while stale or invalid batches never dispatch',async()=>{
  const a={id:'win.update',needsAdmin:true,group:'windows',stamp:'a',size:5};
  const b={id:'win.delivery',needsAdmin:true,group:'windows',stamp:'b',size:10};
  const fake={WIN_TARGETS:[a,b],measureTarget:async t=>t===a?{...a,stamp:'different'}:t};
  const plan=config([a,b],{scanner:fake});
  const result=await review.validate(plan);
  assert.deepEqual(result.chosen,[b]);
  assert.deepEqual(result.skipped,[{id:a.id,reason:'changed'}]);
  for(const ids of [[a.id,a.id],['unlisted'],[]]){
    assert.equal((await review.validate({...plan,ids})).reason,'scope');
  }
  assert.equal((await review.validate({...plan,reason:()=> 'busy'})).reason,'busy');
  const old=Date.now()-1800001;
  assert.equal((await review.validate({...plan,previous:{...plan.previous,when:old},proof:{...plan.proof,when:old}})).reason,'expired');
  assert.equal((await review.validate({...plan,filter:()=>({items:[]})})).reason,'protected');
});
test('issue drafts only include enumerated data and open a fixed public project',()=>{
  const secret='private-name-123';
  const input={operation:'cleanup',reason:'changed',selected:3,changed:1,
    ids:['win.temp.user','vhdx:C:/Users/'+secret,'docker.image:'+secret,secret],path:secret,log:secret,error:secret,locked:secret};
  const {text,url}=draft(input,'3.3.1');
  assert.ok(!text.includes(secret) && !url.includes(secret));
  assert.ok(text.includes('win.temp.user') && text.includes('Changed or missing files · 1'));
  const u=new URL(url);
  assert.equal(u.origin+u.pathname,'https://github.com/h63016401/DiskWarden/issues/new');
  assert.equal(text,u.searchParams.get('title')+'\n\n'+u.searchParams.get('body'));
  assert.ok(!draft({...input,operation:secret,reason:secret},'3.3.1').text.includes(secret));
});
test('developer caches require the same exact inventory as Windows and refuse replay',windows,async t=>{
  const {write,measure}=await fixture(t);
  const previous=await write('dev.npm','a');
  const changed=await write('dev.npm','b');
  const row=await measure('dev.npm');
  assert.ok(row.fileReview);
  const after=await write('dev.npm','new');
  await fs.writeFile(changed,'replacement');
  const validation=await review.validate(config([row]));
  assert.equal(validation.chosen.length,1);
  const r=await cleaner.runItem(row);
  assert.equal(r.noteVars.changed,1);
  assert.equal(r.freed,4);
  await assert.rejects(fs.access(previous),{code:'ENOENT'});
  assert.equal(await fs.readFile(changed,'utf8'),'replacement');
  assert.equal(await fs.readFile(after,'utf8'),'1234');
  assert.equal((await cleaner.runItem(row)).ok,false);
});

test('native cache mode rejects paths outside its catalog, links and stale identities',windows,async t=>{
  const {write,measure,folder,root}=await fixture(t);
  const target='browser.edge';
  const safe=await write(target,'ok');
  const swap=await write(target,'replace');
  const redirected=await write(target,'branch/inside');
  const hard=await write(target,'linked');
  const before=await measure(target);
  await fs.rename(swap,swap+'.old');
  await fs.writeFile(swap,'abcd');
  await fs.link(hard,path.join(root,'alias'));
  const outside=path.join(root,'elsewhere');
  await fs.rename(path.dirname(redirected),outside);
  await fs.symlink(outside,path.dirname(redirected),'junction');
  const helper=require('../src/main/native');
  const key=files.fingerprint(await fs.lstat(safe,{bigint:true}));
  const hex=Buffer.from(key,'base64').toString('hex');
  const batch={target,rows:[[0,'ok',hex]]};
  assert.equal(await helper.once('removeReviewed',batch),null);
  const w=helper.worker(null,'reviewed-cache');
  try{
    for(const malformed of [{target:'unlisted',rows:batch.rows},{...batch,root:folder(target)},
      {target,rows:[[0,safe,hex]]},{target,rows:[[0,'ok',hex],[0,'..\\evil',hex]]}]){
      assert.equal(await w.request('removeReviewed',malformed),null);
      assert.equal(await fs.readFile(safe,'utf8'),'1234');
    }
  }finally{w.close();}
  const result=await cleaner.runItem(before);
  assert.equal(result.engine,'rust');
  assert.equal(result.noteVars.n,1);
  assert.equal(result.noteVars.changed,3);
  await assert.rejects(fs.access(safe),{code:'ENOENT'});
  assert.equal(await fs.readFile(swap,'utf8'),'abcd');
  assert.equal(await fs.readFile(redirected,'utf8'),'1234');
  assert.equal(await fs.readFile(hard,'utf8'),'1234');
});

test('Windows exclusive lock survives native cleanup and other files proceed',windows,async t=>{
  const {write,measure}=await fixture(t);
  const locked=await write('dev.pip','locked.bin');
  const plain=await write('dev.pip','unlocked.bin');
  const item=await measure('dev.pip');
  const ps=require('node:child_process').spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    '$ErrorActionPreference="Stop";$f=[IO.File]::Open($env:DW_TEMP_LOCK,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None);try{[Console]::WriteLine("ready");[void][Console]::ReadLine()}finally{$f.Dispose()}'],
    {env:{...process.env,DW_TEMP_LOCK:locked},windowsHide:true,stdio:['pipe','pipe','inherit'],timeout:25000});
  const {once}=require('node:events');
  const done=once(ps,'exit');
  try{
    const [ready]=await Promise.race([once(ps.stdout,'data'),done]);
    assert.equal(String(ready).trim(),'ready');
    const r=await cleaner.runItem(item);
    assert.equal(r.engine,'rust');assert.equal(r.noteVars.locked,1);assert.equal(r.freed,4);
  }finally{ps.stdin.end('release\n');await done;}
  assert.equal(await fs.readFile(locked,'utf8'),'1234');
  await assert.rejects(fs.access(plain),{code:'ENOENT'});
});
test('indeterminate helper outcome is never replayed through Node',windows,async t=>{
  const {write,measure}=await fixture(t);
  const file=await write('dev.yarn','cache');
  const item=await measure('dev.yarn');
  t.mock.method(require('../src/main/native'),'worker',()=>({request:async()=>undefined,close(){}}));
  const r=await cleaner.runItem(item);
  assert.equal(r.ok,false);
  assert.equal(r.noteKey,'repair.interrupted');
  assert.equal((await cleaner.runItem(item)).ok,false);
  assert.equal(await fs.readFile(file,'utf8'),'1234');
});
