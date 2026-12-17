'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const native=require('../src/main/native');
const {analyze,findDuplicates}=require('../src/main/analyzer');
const {guardCopies}=require('../src/main/content-safety');
async function fixture(t){
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'dw-native-'));
  t.after(async()=>{
    const real=await fs.realpath(root);
    assert.ok(real===root && path.dirname(real)===parent && /^dw-native-\w+$/.test(path.basename(real)));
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

test('native enumeration preserves Node stamps, links, projects and ASAR file sizes',async t=>{
  const {root,write}=await fixture(t);
  const one=await write('專案/node_modules/app.asar','weights');
  await write('專案/package.json','{}');
  const outside=await write('other/blob','0123456789');
  await fs.link(outside,path.join(root,'other','alias'));
  await fs.symlink(path.dirname(one),path.join(root,'redirect'),'junction');
  assert.equal(await native.once('hello',{}),'1.0.0');
  const rows=await native.once('directory',{path:path.dirname(one)});
  assert.equal(rows[0].info[0],7);
  assert.ok((await native.once('directory',{path:path.join(root,'redirect')})).blocked);
  const a=await analyze(root);
  const b=await analyze(root,{native:false});
  for(const key of ['size','files','links']) assert.equal(a.root[key],b.root[key],key);
  // NTFS resident allocations can be smaller than one Node 512-byte block.
  const allocated=await Promise.all(['專案','專案/node_modules','other'].map(dir=>native.once('directory',{path:path.join(root,dir)})));
  const unique=new Map(allocated.flat().filter(row=>row.info).map(row=>[row.info[4],row.info[1]]));
  assert.equal(a.root.allocated,[...unique.values()].reduce((n,b)=>n+b,0));
  assert.equal(a.stats.bytes,19);
  assert.equal(a.largest.find(r=>r.path===one).stamp,b.largest.find(r=>r.path===one).stamp);
  assert.deepEqual(a.projects,b.projects);
  assert.equal(await native.once('hash',{path:outside,size:10,head:false}),null);
});
test('hash the full content and keep an independently verified duplicate',async t=>{
  const {write}=await fixture(t);
  const data=Buffer.alloc(1024*1024,3);
  const a=await write('甲.bin',data),b=await write('乙.bin',data);
  const hash=createHash('sha256').update(data).digest('hex');
  assert.equal(await native.once('hash',{path:a,size:data.length,head:false}),hash);
  assert.equal(await native.once('hash',{path:a,size:100,head:true}),null);
  data[data.length-1]=5;
  const c=await write('丙.bin',data);
  const sets=[[data.length,[a,b,c]]];
  const result=await findDuplicates(sets);
  assert.deepEqual(result,await findDuplicates(sets,{native:false}));
  assert.deepEqual(result.groups[0].paths,[a,b]);
  assert.equal((await guardCopies(result.groups,[a,b])).size,2);
  assert.equal((await guardCopies(result.groups,[a])).size,0);
  await fs.writeFile(b,data);
  assert.equal((await guardCopies(result.groups,[a])).size,1);
});
test('unknown operations fail closed and an already cancelled walk stops immediately',async t=>{
  const {root}=await fixture(t);
  assert.equal(await native.once('unrecognized',{}),null);
  const result=await analyze(root,{cancel:{cancelled:true}});
  assert.ok(result.stats.cancelled);
});
test('native diagnostics count weight ownership, verify project markers and clamp reclaimable limits',async t=>{
  const {root,write}=await fixture(t);
  await write('target/sub/dep','x');
  const kind=async()=> (await native.once('directory',{path:root})).find(r=>r.name==='target').project;
  assert.equal(await kind(),null);
  await write('Cargo.toml','[package]');
  assert.equal(await kind(),'rust');
  assert.equal((await analyze(root)).projects[0].kind,'rust');
  const weights=await native.once('weights',{versions:[[['one',15],['two',8]],[['two',8]]]});
  assert.deepEqual(weights,{rows:[[23,8],[8,8]],shared:8});
  assert.deepEqual(await native.once('docker',{rows:[['2GB','1GiB (54%)'],['5MB','7MB']]}),
    [[2e9,1073741824],[5e6,5e6]]);
});
test('native activity stays local, application paths match only directory boundaries',async t=>{
  const {root,write}=await fixture(t);
  const live=await native.once('processes',{});
  assert.ok(live.some(p=>p.toLowerCase()===process.execPath.toLowerCase()));
  const location=path.join(root,'Sample');
  await write('Sample/config','abc');
  const helpers=await native.once('leftovers',{path:location});
  assert.deepEqual(helpers,['config']);
  const raw={scope:'user',key:'Sample',name:'Sample',command:'uninstall.exe',location};
  const io={programs:[root],user:root,read:async()=>[raw],processes:async()=>[path.join(root,'Sample2','run.exe')]};
  const apps=require('../src/main/apps').createApps(io);
  assert.equal((await apps.list()).items[0].running,false);
  io.processes=async()=>[path.join(location,'run.exe')];
  const result=await apps.list();
  assert.equal(result.items[0].running,true);
  assert.ok(!JSON.stringify(result).includes('run.exe'));
  await fs.symlink(root,path.join(location,'cycle'),'junction');
  assert.equal(await native.once('leftovers',{path:location}),false);
});
test('tray summaries are bounded, do not follow junctions and never authorize cleanup',async t=>{
  const {root,write}=await fixture(t);
  const item=await write('cache/sub/item.bin','1234');
  await write('cache/top.bin','abc');
  await write('external/inside/secret.bin','do not count');
  const cache=path.join(root,'cache');
  await fs.symlink(path.join(root,'external'),path.join(cache,'link'),'junction');
  const watch=require('../src/main/storage-watch');
  const scanner=require('../src/main/scanner');
  const [s]=await watch.sample([cache],true);
  assert.equal(s.size,7);
  assert.equal(s.partial,false);
  assert.equal(s.files,2);
  assert.deepEqual(s.children,[{name:'sub',local:4}]);
  const [linked]=await watch.sample([path.join(cache,'link','inside')]);
  assert.equal(linked.partial,true);
  const [cut]=await watch.sample([cache],false,1);
  assert.equal(cut.partial,true);
  const spec={dir:cache,id:'win.temp.user',risk:'safe'};
  const samples=await scanner.sampleWindows([spec]);
  const row=await scanner.measureTarget(spec,{samples});
  assert.equal(row.size,7);
  assert.ok(!require('../src/main/scanned-files').has(row));
  const when=Date.now();
  assert.equal(require('../src/main/review').invalidReason({when,items:[row],summaryOnly:true},[row.id],{when}),'replaced');
  assert.equal(await fs.readFile(item,'utf8'),'1234');
});
test('batch attributes keep input positions, reject redirected parents and unknown files',async t=>{
  const {root,write}=await fixture(t);
  const file=await write('folder/example.txt','read');
  const link=path.join(root,'link');
  await fs.symlink(path.dirname(file),link,'junction');
  const paths=[file,path.join(root,'missing'),path.join(link,'example.txt'),root];
  const rows=await native.once('attributes',{paths});
  assert.equal(rows[0][1],'local');
  assert.equal(rows[1],null);assert.equal(rows[2],null);assert.equal(rows[3][1],'protected');
  const {readable}=require('../src/main/content-safety');
  assert.deepEqual([...await readable(paths)],[file]);
  assert.equal((await readable(paths,undefined,null,{cancelled:true})).size,0);
  assert.equal(await native.once('attributes',{paths:Array(1025).fill(file)}),null);
});
test('one Rust walk delivers progress, matches the legacy tree and restricts project markers',async t=>{
  const {root,write}=await fixture(t);
  for(let i=0;i<80;i++) await write('folder-'+i+'/deep/name.'+(i%3),'test');
  await write('tool/target/stale.bin','abc');
  await write('tool/Cargo.toml','manifest');
  await write('other/target/keep.bin','abc');
  await write('node_modules/a/.git/config','secret');
  const progress=[];
  const a=await analyze(root,{onProgress:p=>progress.push(p)});
  assert.equal(a.stats.engine,'rust');
  const b=await analyze(root,{native:false});
  assert.equal(a.stats.files,b.stats.files);
  assert.equal(a.stats.dirs,b.stats.dirs);
  assert.equal(a.root.size,b.root.size);
  assert.deepEqual(a.projects,b.projects);
  assert.ok(a.projects.find(p=>p.kind==='node').protected);
  assert.equal(a.projects.filter(p=>p.kind==='rust').length,1);
  assert.ok(progress.some(p=>p.branch));
  assert.deepEqual(a.extensions.map(r=>r.ext).sort(),b.extensions.map(r=>r.ext).sort());
  const {Cancel}=require('../src/main/analyzer');
  const cancel=new Cancel();
  let events=0;
  const aborted=await analyze(root,{cancel,onProgress:()=>{events++;cancel.cancel();}});
  assert.ok(aborted.stats.cancelled);assert.equal(events,1);
  const paused=new Cancel();
  paused.pause(true);
  setTimeout(()=>paused.pause(false),50);
  const resumed=await analyze(root,{cancel:paused});
  assert.equal(resumed.stats.bytes,a.stats.bytes);
});
test('Windows and AI inventory preserve exact Node identity stamps and skip links',async t=>{
  const {root,write}=await fixture(t);
  const file=await write('temp/測試.bin','abc');
  const reader=require('../src/main/metadata').createReader();
  try{
    const rows=await reader.batch([file,root,path.join(root,'missing')]);
    const {fileStamp}=require('../src/main/analyzer');
    assert.equal(fileStamp(rows[0]),fileStamp(await fs.lstat(file,{bigint:true})));
    assert.ok(rows[1].isDirectory());assert.equal(rows[2],null);
    const link=path.join(root,'alias');
    await fs.symlink(path.dirname(file),link,'junction');
    assert.ok((await reader.batch([link]))[0].blocked);
    const spec={id:'win.temp.user',dir:path.dirname(file),risk:'safe'};
    const {measureTarget}=require('../src/main/scanner');
    assert.equal((await measureTarget(spec)).size,3);
    await fs.link(file,path.join(root,'other'));
    assert.equal(await measureTarget(spec),null);
  }finally{reader.close();}
});
test('independent review has veto only, cannot be replayed or contain private paths',async()=>{
  const review=require('../src/main/review');
  const when=Date.now(), a={id:'win.update',group:'windows',path:'C:\\private\\hidden',size:10,stamp:'1'};
  const previous={items:[a],when};
  const args={previous,ids:[a.id],proof:{when},compact:false,retention:'all',
    filter:s=>s,reason:()=>null,scanner:{WIN_TARGETS:[a],measureTarget:async()=>a}};
  const result=await review.validate({...args,preview:async(op,input)=>{
    assert.equal(op,'review');assert.ok(!JSON.stringify(input).includes('private'));
    return native.once(op,input);
  }});
  assert.deepEqual(result.chosen,[a]);
  const denial=await review.validate({...args,preview:async()=>({rows:['changed']})});
  assert.equal(denial.reason,'disagreement');
  const escalation=await review.validate({...args,filter:()=>({items:[]}),preview:async()=>({rows:['allow']})});
  assert.equal(escalation.reason,'disagreement');
  assert.ok(review.consume(previous));
  assert.ok(!review.consume(previous));
  assert.equal((await review.validate(args)).reason,'replaced');
});
