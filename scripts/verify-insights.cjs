'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createMonitor, recommendations, standardUsage, threshold } = require('../src/main/insights');
const { createInventory } = require('../src/main/ai');

const MB = 1024 ** 2, GB = 1024 ** 3, DAY = 86400000;
const now = Date.UTC(2026, 11, 13);
const dirs = async t => {
  const home = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dw-insights-'));
  t.after(() => fs.rm(home,{recursive:true,force:true}));
  return home;
};
function setup(file) {
  const prefs = { notifyGrowthGB:2, notificationsEnabled:true };
  let time = now;
  const calls = [];
  const options = { file, now:()=>time, settings:()=>prefs, notify:alerts=>{calls.push(alerts);return true;} };
  return { monitor:createMonitor(options), calls, prefs, tick:ms=>{time+=ms;}, restart:()=>createMonitor(options) };
}

test('rank recommendations by verified bytes, skip new, small, partial and protected data', () => {
  const cache = (id, size, days, overrides={}) => ({
    id, group:'tools', tool:'Cursor', kind:'cache', risk:'safe', size:GB, reclaimable:size*MB,
    modified:now-days*DAY, ...overrides,
  });
  const items = [
    cache('a',10,7),cache('b',100,1,{tool:'Windsurf'}),cache('c',100,9),cache('old',9,31),
    cache('recent',999,0.99),cache('small',99,6),cache('future',500,-1),
    ...[{partial:true},{tool:'Codex'},{risk:'protected'},{kind:'history'},{risk:'review'},
      {modified:0},{group:'models'},{group:'projects'},{size:3}].map(x=>cache('blocked',500,60,x)),
  ];
  const tips = recommendations(items,now);
  assert.deepEqual(tips.map(i=>i.id),['c','b','a']);
  assert.equal(tips[0].bytes,100*MB);
  assert.equal(tips[0].days,9);
});

test('first sample sets a baseline, then alerts once per source, even across restarts', async t => {
  const file=path.join(await dirs(t),'growth.json');
  const {monitor,calls,tick,restart}=setup(file);
  await monitor.record('ai',{Cursor:GB,Ollama:2*GB,'private project':GB});
  assert.equal(monitor.report().compared,0);
  tick(3600000);
  await monitor.record('ai',{Cursor:3*GB,Ollama:6*GB,'private project':40*GB});
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].map(a=>a.name),['Ollama','Cursor']);
  assert.equal(calls[0][1].delta,2*GB);
  assert.equal(calls[0][0].from,now);
  assert.equal((await fs.readFile(file,'utf8')).includes('private project'),false);
  const fresh=restart();
  tick(3600000);
  await fresh.record('ai',{Cursor:4*GB,Ollama:6*GB});
  assert.equal(calls.length,1);
  tick(DAY+1);
  await fresh.record('ai',{Cursor:10*GB});
  assert.equal(fresh.report().compared,0);
  tick(60000);
  await fresh.record('ai',{Cursor:12*GB});
  assert.equal(calls.length,2);
  await fresh.resetAI();
  assert.equal(restart().report().compared,0);
});

test('standard sources and AI use independent clocks, partial or missing readings are not zero',async()=>{
  const {monitor,calls,tick,prefs}=setup();
  const usage=standardUsage([
    {id:'dev.npm',group:'dev',size:GB}, {id:'win.update',group:'windows',size:GB,partial:true},
    {id:'docker.buildcache',group:'docker',size:4*GB}, {id:'docker.image.private',group:'docker',size:GB},
  ]);
  assert.deepEqual(usage,{'dev.npm':GB,'docker.buildcache':4*GB});
  await monitor.record('standard',usage);
  await monitor.record('ai',{Codex:5*GB,Cursor:NaN});
  tick(60000);
  await monitor.record('ai',{Codex:GB,Cursor:7*GB});
  await monitor.record('standard',{'dev.npm':2*GB,'win.update':12*GB});
  assert.equal(calls.length,0);
  assert.equal(monitor.report().increases.length,1);
  assert.equal(monitor.report().increases[0].alert,false);
  prefs.notifyGrowthGB=0.5;
  assert.equal(monitor.report().increases[0].alert,true);
  prefs.notificationsEnabled=false;
  await monitor.record('standard',{'dev.npm':3*GB});
  assert.equal(calls.length,0);
  prefs.notificationsEnabled=true;
  await monitor.record('standard',{'dev.npm':4*GB});
  assert.equal(calls.length,1);
  assert.equal(threshold(-10),2);
  assert.equal(threshold(Infinity),2);
  assert.equal(threshold(0.1),0.1);
});

test('concurrent saves preserve both channels, history stays bounded, invalid state recovers', async t=>{
  const file=path.join(await dirs(t),'growth.json');
  await fs.writeFile(file,'broken json');
  const {monitor,tick,restart}=setup(file);
  await Promise.all(Array.from({length:120},(_,i)=>{
    tick(600000);
    return Promise.all([monitor.record('ai',{Cursor:i}),monitor.record('standard',{'dev.npm':i})]);
  }));
  const db=JSON.parse(await fs.readFile(file,'utf8'));
  assert.ok(db.ai.length<=100 && db.standard.length<=100);
  assert.deepEqual(restart().report().increases.map(i=>i.delta),[119,119]);
});

test('read-only sampling skips projects, custom folders and exclusions without invalidating an open batch',async t=>{
  const home=await dirs(t);
  const roaming=path.join(home,'roaming');
  const options={home,roaming,env:{},inUse:async()=>false};
  const write=async rel=>{
    const p=path.join(home,rel);
    await fs.mkdir(path.dirname(p),{recursive:true});
    await fs.writeFile(p,'sample');
    return p;
  };
  const cache=await write('roaming/Cursor/GPUCache/data_0');
  const protectedFile=await write('.codex/sessions/demo.jsonl');
  await write('extra/Ollama/model.gguf');
  await write('repo/playwright-report/file.png');
  const cfg={projects:[path.join(home,'repo')],models:[path.join(home,'extra/Ollama')]};
  const inventory=createInventory(options);
  const open=await inventory.scan(cfg);
  assert.deepEqual(open.usage,{Cursor:6,Codex:6});
  const sampler=createInventory({...options,monitorOnly:true});
  const sample=await sampler.scan({...cfg,exclude:[path.join(home,'.codex')]});
  assert.deepEqual(sample,{usage:{Cursor:6}});
  assert.deepEqual((await createInventory({...options,monitorOnly:true,limit:1}).scan()).usage,{});
  const id=open.items.find(i=>i.tool==='Cursor').id;
  const [result]=await inventory.clean(open.batch,[id]);
  assert.equal(result.removed,1);
  await assert.rejects(fs.stat(cache),{code:'ENOENT'});
  assert.equal(await fs.readFile(protectedFile,'utf8'),'sample');
});
