'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {consistent}=require('../src/main/review');
const {readable,guardCopies}=require('../src/main/content-safety');
const {forecast}=require('../src/main/storage-watch');
const {amounts,processed}=require('../src/shared/overview');

test('weekly events do not split comparable daily samples',()=>{
  const day=86400000,at=20*day;
  const rows=Array.from({length:8},(_,i)=>({at:at-(7-i)*day,letter:'C:',free:120-2*i,total:500}));
  rows.splice(7,0,{at:at-day/2,free:107,auto:true});
  assert.equal(forecast(rows,at).days,53);
});
test('internal, partial, pending and legacy bytes do not inflate host totals',()=>{
  assert.deepEqual(amounts([{group:'docker',size:121},{group:'vhdx',size:134},{partial:true,size:8}]),{host:134,internal:121,partial:true});
  assert.equal(processed({freed:8}),0);
  assert.equal(processed({source:'analyze',schema:2,freed:10}),0);
  assert.equal(processed({source:'manual',schema:2,freed:8}),8);
});
test('review proof expires on scope, file, age or retention changes',()=>{
  const previous={when:10,items:[{id:'a',path:'a',stamp:'digest',size:9}]};
  const compare=(changes={},retention='week',time=11)=>consistent(previous,{items:[{...previous.items[0],...changes}]},['a'],{when:10,retention:'week'},retention,time);
  assert.ok(compare());
  for(const changes of [{path:'b'},{partial:true},{stamp:'new'},{size:10},{needsAdmin:true}]) assert.ok(!compare(changes));
  assert.ok(compare({},'all')); // Docker policy does not invalidate Windows caches.
  const docker={when:10,items:[{id:'docker.buildcache',size:9}]};
  assert.ok(!consistent(docker,docker,['docker.buildcache'],{when:10,retention:'week'},'all',11));
  assert.ok(!compare({},'week',1800011));
});
test('combined selections cannot remove the last verified local copy',async()=>{
  const files=['A','B'],both=async()=>new Set(files);
  const check=(paths,verify=async()=>true,inspect=both)=>guardCopies([{paths:files,hash:'h'}],paths,verify,inspect);
  assert.equal((await check(['A'])).size,0);
  assert.equal((await check(files)).size,2);
  assert.ok((await check(['A'],async p=>p!=='B')).has('A'));
  assert.ok((await check(['A'],undefined,async()=>new Set(['A']))).has('A'));
  assert.deepEqual([...await readable(files,async()=>({stdout:'0\r\n'}))],['A']);
  assert.equal((await readable(files,async()=>({failed:true}))).size,0);
});
