'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {createIndex}=require('../src/main/model-versions');
const {simulate,status,breakdown}=require('../src/shared/model-usage');
const gb=2**30,root=process.cwd();
async function store(extra=0,external=0){
  const index=createIndex('Hugging Face',root);
  const add=(v,name,size,links=1)=>index.file(path.join(root,'models--a--b','snapshots',v,name),name,size*gb,links);
  await add('a','a',3);await add('b','b',2);
  for(const v of ['a','b']) await add(v,'shared',7,2+extra+external);
  for(let n=0;n<extra;n++) await add('z'+n,'shared',7,2+extra);
  return index.results();
}
test('model simulations deduplicate within selections and account for hidden references',async()=>{
  const data=await store();
  assert.equal(simulate(data,[0]).estimate,3*gb);
  assert.equal(simulate(data,[0]).retained,7*gb);
  assert.equal(simulate(data,[0,1]).estimate,12*gb);
  assert.equal(simulate(data,[0,1]).total,19*gb);
  assert.equal(simulate(await store(1),[0,1]).estimate,5*gb);
  const many=await store(99);
  assert.equal(many.versions.length,100);
  const choice=simulate(many,many.versions.map((_,i)=>i));
  assert.equal(choice.estimate,5*gb);
  assert.equal(choice.shared[0].hidden,1);
  assert.ok(choice.shared[0].extra[0].includes('/z'));
});
test('unknown formats, external links and partial scans fail closed',async()=>{
  assert.equal(simulate(await store(0,1),[0,1]).estimate,null);
  assert.equal(simulate({...await store(),partial:true},[0]).estimate,null);
  assert.equal(simulate({},[]).estimate,null);
});
test('activity hints and protected usage summaries stay separate from eligibility',()=>{
  const now=9*86400000;
  assert.equal(status({},now),'unknown');
  assert.equal(status({modified:now+1},now),'unknown');
  assert.equal(status({modified:now},now),'active');
  assert.equal(status({modified:2*86400000},now),'idle');
  const [row]=breakdown(['sqlite','history','worktree','model'].map(kind=>({tool:'A',kind,size:3})));
  assert.equal(row.total,12);
  assert.equal(row.logs,3);
  assert.equal(row.history,3);
  assert.equal(row.trees,3);
});
