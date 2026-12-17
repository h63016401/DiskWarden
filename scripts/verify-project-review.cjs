'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {analyze}=require('../src/main/analyzer');
const {createReview}=require('../src/main/project-review');
async function fixture(t){
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'dw-review-'));
  t.after(async()=>{
    const real=await fs.realpath(root);
    assert.ok(real===root && path.dirname(real)===parent && /^dw-review-\w+$/.test(path.basename(real)));
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  async function write(name,data){
    const file=path.join(root,name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,data);
    return file;
  }
  return {root,write};
}

async function setup(t){
  const {root,write}=await fixture(t);
  const file=await write('node_modules/d/lib/index.js','test');
  const paths=[path.join(root,'node_modules')];
  let scan=await analyze(root),at=1;
  const config={current:()=>scan,protectedPath:()=>false,now:()=>at};
  const review=createReview(config);
  return {root,write,file,paths,review,config,expire:()=>at+=1800000,replace:()=>scan={...scan}};
}
test('deep changes before confirmation never expand scope',async t=>{
 const {review,paths,write,file}=await setup(t);
 await write('node_modules/d/lib/new.txt','new');
 assert.equal((await review.prepare(paths)).reason,'changed');
 assert.equal(await fs.readFile(file,'utf8'),'test');
});
test('same-size replacement before preview is not silently added to the selection',async t=>{
  const {review,paths,file}=await setup(t);
  await fs.rename(file,file+'.previous');
  await fs.writeFile(file,'xxxx');
  await fs.unlink(file+'.previous');
  assert.equal((await review.prepare(paths)).reason,'changed');
  assert.equal(await fs.readFile(file,'utf8'),'xxxx');
});
for(const kind of ['new','replace','git','hardlink','junction','expire','rescan','cancel','wrong token','locked']){
 test('preserve project on '+kind,async t=>{
  const {review,paths,file,write,root,expire,replace}=await setup(t);
  const plan=await review.prepare(paths);
  assert.ok(plan.token && !JSON.stringify(plan).includes('index.js'));
  if(kind==='new') await write('node_modules/d/lib/added.txt','new');
  if(kind==='git') await write('node_modules/d/lib/.git/config','cfg');
  if(kind==='replace'){await fs.rename(file,file+'.old');await fs.writeFile(file,'xxxx');await fs.unlink(file+'.old');}
  if(kind==='hardlink') await fs.link(file,path.join(root,'copy'));
  if(kind==='junction') await fs.symlink(root,path.join(paths[0],'d','link'),'junction');
  if(kind==='expire') expire();
  if(kind==='rescan') replace();
  if(kind==='cancel') review.cancel();
  if(kind==='locked') t.mock.method(fs,'unlink',async()=>{throw Object.assign(Error('locked'),{code:'EBUSY'});});
  const r=await review.execute(kind==='wrong token'?'other':plan.token);
  assert.ok(r.reason||!r.results[0].ok);
  assert.equal((await fs.stat(file)).size,4);
  assert.equal((await review.execute(plan.token)).reason,'stale');
 });
}
test('bounded inventory, selection and successful one-time removal',async t=>{
 const {review,paths,config}=await setup(t);
 assert.equal((await review.prepare([...paths,...paths])).reason,'scope');
 assert.equal((await createReview({...config,limit:1}).prepare(paths)).reason,'limit');
 const plan=await review.prepare(paths);
 const result=await review.execute(plan.token);
 assert.equal(result.freed,4);assert.ok(result.ok);
 await assert.rejects(fs.stat(paths[0]),{code:'ENOENT'});
 assert.equal((await review.execute(plan.token)).reason,'stale');
});
test('a new file after the last inventory survives and prevents rmdir',async t=>{
 const {review,paths,file}=await setup(t);
 const plan=await review.prepare(paths),unlink=fs.unlink;
 const extra=path.join(path.dirname(file),'new');
 t.mock.method(fs,'unlink',async p=>{await fs.writeFile(extra,'keep');await unlink(p);});
 const result=await review.execute(plan.token);
 assert.equal(result.ok,false);
 assert.equal(await fs.readFile(extra,'utf8'),'keep');
});
