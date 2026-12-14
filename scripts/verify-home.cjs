'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {sources,recommendations,report,content}=require('../src/shared/overview');
const {selectRelease}=require('../src/main/updates');
const MB=2**20;
const scan={drive:{total:500*MB,free:200*MB,letter:'C:'},
  items:[
    {id:'dev.npm',name:'privateName',group:'dev',risk:'safe',size:17*MB},
    {id:'docker.buildcache',group:'docker',risk:'safe',size:100*MB},
    {id:'locked',group:'windows',risk:'safe',size:51*MB,needsAdmin:true},
    {id:'urgent',group:'windows',risk:'review',size:71*MB},
    {id:'partial',group:'dev',risk:'safe',size:39*MB,partial:true}
  ],
  docker:{stats:{buildCache:170*MB,buildCacheReclaimable:100*MB}}
};
const ai={items:[
  {id:'ai1',path:'sensitive',group:'tools',risk:'safe',reclaimable:50*MB,size:52*MB},
  {id:'ai2',path:'sensitive',group:'tools',risk:'safe',reclaimable:70*MB,size:72*MB},
  {id:'model',group:'models',risk:'info',size:500*MB}
],suggestions:[{id:'ai1'}]};

test('personalized priorities preserve safety, age checks and minimum size',()=>{
  const ids=settings=>recommendations(scan,ai,settings).map(c=>c.item.id);
  assert.deepEqual(ids({}),['docker.buildcache','ai1','dev.npm']);
  assert.deepEqual(ids({homePriority:'dev'}),['dev.npm','docker.buildcache','ai1']);
  assert.deepEqual(ids({homePriority:'ai',homeMinimum:100}),['docker.buildcache']);
  assert.deepEqual(ids({homeMinimum:1024}),[]);
});
test('reports use aggregate amounts with no file names or paths and a bounded time range',()=>{
  const now=Date.now();
  const data=report(scan,ai,[{at:now-108000000,total:500*MB,free:182*MB},{at:now,total:500*MB,free:200*MB}],
    [{at:1,freed:50*MB},{at:now,schema:2,freed:1,items:['privateName']}],now);
  assert.equal(data.net,18*MB);
  assert.equal(data.freed,1);
  assert.equal(data.runs,1);
  assert.equal(data.rows[0].measured,170*MB);
  assert.equal(data.rows[3].value,120*MB);
  assert.equal(data.estimate,259*MB);
  assert.doesNotMatch(JSON.stringify(data),/privateName|sensitive/);
  assert.doesNotMatch(content(data,k=>k,String,'en'),/NaN|undefined|privateName|sensitive/);
  assert.equal(sources(scan,null)[3].ready,false);
});
test('stable 2.x can discover the 3.0 installer',()=>{
  const release={tag_name:'v3.0.0',prerelease:false,assets:[
    {name:'DiskWarden-Setup-3.0.0.exe',state:'uploaded',size:100,digest:'sha256:'+'c'.repeat(64)},
    {name:'latest.yml',state:'uploaded'}]};
  assert.ok(selectRelease('2.6.0',[release]).ready);
  assert.equal(selectRelease('3.0.0',[release]),null);
});
