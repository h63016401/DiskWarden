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
  const partial=draft({operation:'cleanup',reason:'locked',events:[{event:'cleanup.partial',reason:'locked',age:0}]},'3.7.0');
  assert.match(partial.text,/cleanup\.partial \/ locked/);
  assert.ok(!draft({events:[{event:secret}]},'3.3.2').text.includes(secret));
  assert.equal(text,new URL(url).searchParams.get('title')+'\n\n'+new URL(url).searchParams.get('body'));
});
test('issue timeline freezes at failure and never opens the browser on its own',async()=>{
  const vm=require('node:vm');
  const path=require('node:path');
  const src=require('node:fs').readFileSync(path.join(__dirname,'../src/renderer/problem.js'),'utf8');
  const els={},requests=[];
  const $=id=>els[id]??={showModal(){},close(){}};
  const window={addEventListener(){},dw:{async diagnostic(action,info){
    const incident=draft(info,'3.7.0');
    requests.push({action,incident});
    return action==='preview'?incident.text:true;
  }}};
  let now=0;
  const api=vm.runInNewContext(src+'\nissues',{window,$,performance:{now:()=>now},t:k=>k});
  api.wire();
  api.mark('scan.start');
  now=2000;
  api.mark('cleanup.confirm');
  now=3500;
  api.result({operation:'cleanup',reason:'locked',locked:1,failed:0,ids:['win.temp.user']},[]);
  assert.equal(requests.length,0);
  now=20000;
  api.mark('retry');
  await $('pReport').onclick();
  const content=$('issueText').textContent;
  assert.match(content,/-4s scan.start/);
  assert.match(content,/-0s cleanup.partial \/ locked/);
  assert.doesNotMatch(content,/retry|cleanup.failed/);
  assert.deepEqual(requests.map(x=>x.action),['preview']);
  await $('issueOpen').onclick();
  assert.deepEqual(requests.map(x=>x.action),['preview','open']);
  assert.equal(requests[1].incident.text,content);
  api.result({operation:'cleanup',reason:'failed',failed:1,locked:1},[]);
  await $('reportProblem').onclick();
  assert.match($('issueText').textContent,/cleanup.failed \/ failed/);
});
