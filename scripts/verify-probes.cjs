'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {probe}=require('../src/main/windows-probes');
const {draft}=require('../src/main/diagnostic');

test('one Windows process per snapshot, precise queries for standalone rechecks', async()=>{
  const calls=[];
  const exec=async script=>{calls.push(script);return {drive:{free:100},distros:[],recyclebin:{size:123},hiberfil:null};};
  assert.deepEqual((await probe(undefined,'C',exec)).drive,{free:100});
  assert.equal(calls.length,1);
  assert.equal((calls[0].match(/ConvertTo-Json/g)||[]).length,1);
  assert.ok(!calls[0].includes('-AsArray'));
  assert.equal((await probe('recyclebin','C',exec)).size,123);
  assert.doesNotMatch(calls[1],/Get-Volume|Get-CimInstance|Lxss/);
  await assert.rejects(probe('drive','invalid',exec));
  await assert.rejects(probe('bad','C',exec));
  assert.equal(calls.length,2);
});
test('Windows PowerShell returns the four named results even without WSL',{skip:process.platform!=='win32'},async()=>{
  const result=await probe();
  assert.deepEqual(Object.keys(result).sort(),['distros','drive','hiberfil','recyclebin']);
  assert.ok(Array.isArray(result.distros));
  assert.ok(result.drive?.total>0);
});
test('reports bound log length, whitelist codes and exclude text and absolute times',()=>{
  const secret='user-secret';
  const events=[{event:'scan.start'},...Array(7).fill({event:'scan.done',code:secret,reason:secret,at:secret,age:77}),
    {event:'cleanup.failed',code:'space',age:0,reason:'locked',message:secret}];
  const {text,url}=draft({operation:'cleanup',events},'3.3.2');
  assert.doesNotMatch(text,/scan.start|user-secret/);
  assert.match(text,/-0s cleanup.failed \/ locked \/ space/);
  assert.equal((text.match(/scan.done/g)||[]).length,7);
  assert.ok(!url.includes(secret));
  assert.ok(!draft({events:[{event:secret}]},'3.3.2').text.includes(secret));
  assert.equal(text,new URL(url).searchParams.get('title')+'\n\n'+new URL(url).searchParams.get('body'));
});
