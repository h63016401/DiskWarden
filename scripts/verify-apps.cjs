'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createApps } = require('../src/main/apps');

// No Windows commands, registry changes, process termination or real recycling.
async function fixture(t, changes={}) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'dw-apps-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const user=path.join(root,'Programs'), name='Sample Studio';
  const location=path.join(user,name), exe=path.join(location,'Uninstall.exe');
  const stores=Object.fromEntries(['roaming','local','low','shared'].map(k=>[k,path.join(root,k)]));
  const paths={install:location};
  function put(file,data='test') {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,data);
  }
  put(exe);
  put(path.join(location,'studio.exe'));
  for (const [kind,p] of Object.entries(stores)) {
    paths[kind]=path.join(p,name);
    put(path.join(p,name,'data.txt'));
  }
  const raw={name,scope:'user',location,key:'sample',command:`"${exe}" /currentuser`,msi:false,
    version:'1.0',size:1024,publisher:'Example',hidden:false,...changes};
  const state={rows:[raw],active:[],time:0,moved:[],settings:0,commands:[],locked:[]};
  const io={
    user,programs:[user],stores,msiexec:exe,
    read:async()=>structuredClone(state.rows),
    now:()=>state.time,active:async()=>state.active,protection:()=>p=>state.locked.includes(p),
    launch:async cmd=>{state.commands.push(cmd);state.rows=[];return 0;},
    settings:async()=>{state.settings++;},
    trash:async p=>{
      assert.ok(Object.values(paths).includes(p));
      fs.renameSync(p,path.join(root,'bin-'+state.moved.length));
      state.moved.push(p);
    },
    forget:async (app,dir)=>{
      assert.deepEqual(app,raw);
      assert.equal(dir,location);
      assert.ok(!fs.existsSync(dir));
      state.rows=[];
    },
  };
  const service=createApps(io);
  const item=(await service.list()).items[0];
  return {state,raw,service,item,id:item?.id,paths,put,io,exe,root};
}

test('direct EXE uninstall scans automatically and leaves explicit choices',async t=>{
  const {state,service,id,paths,exe}=await fixture(t);
  const result=await service.uninstall(id);
  assert.deepEqual(state.commands,[{exe,args:['/currentuser']}]);
  assert.equal(result.installed,false);
  assert.equal(result.items.length,5);
  assert.equal(result.items.find(i=>i.kind==='shared').locked,true);
  const item=result.items.find(i=>i.kind==='roaming');
  assert.equal(item.files,1);
  assert.equal(item.size,4);
  assert.deepEqual(state.moved,[]);
  assert.equal((await service.recycle(id,[item.token])).notice,'moved');
  assert.deepEqual(state.moved,[paths.roaming]);
  assert.equal((await service.recycle(id,[item.token])).error,'stale');
});

test('MSI uses a GUID with /x, never arbitrary arguments',async t=>{
  const key='{12345678-1234-1234-1234-123456789ABC}';
  const {state,service,id,item,exe}=await fixture(t,{msi:true,key,command:'msiexec /I'+key+' /quiet'});
  assert.equal(item.force,false);
  await service.uninstall(id);
  assert.deepEqual(state.commands,[{exe,args:['/x',key,'/norestart']}]);
});

test('untrusted commands, argument injection and bad MSI IDs open Settings only',async t=>{
  for (const changes of [{command:'cmd /c something'},{msi:true,key:'bogus'}, {command:'rundll32 x'},
    {command:'"C:\\Temp\\uninstall.exe" /currentuser & echo bad'}]) {
    const {service,id,state,item}=await fixture(t,changes);
    assert.equal(item.force,false);
    assert.equal((await service.uninstall(id)).notice,'settings');
    assert.equal(state.settings,1);
    assert.equal(state.commands.length,0);
  }
});

test('forced removal skips a broken uninstaller and only moves the verified install',async t=>{
  const {state,service,id,item,paths,exe}=await fixture(t,{location:'',name:'Sample Studio 1.0'});
  fs.unlinkSync(exe);
  assert.equal(item.force,true);
  const scan=await service.scan(id);
  assert.ok(scan.force);
  assert.ok(scan.items.every(i=>i.locked));
  const done=await service.force(id,scan.force);
  assert.equal(done.installed,false);
  assert.equal(done.notice,'forced');
  assert.deepEqual(state.moved,[paths.install]);
  assert.equal(state.commands.length,0);
  assert.equal(done.items.filter(i=>!i.locked).length,3);
});

test('cancellation and still registered apps never unlock user data',async t=>{
  const {io,id,service,state}=await fixture(t);
  io.launch=async()=>1602;
  const result=await service.uninstall(id);
  assert.equal(result.notice,'cancelled');
  assert.equal((await service.recycle(id,[result.items[1].token])).error,'stale');
  io.launch=async()=>0;
  assert.equal((await service.uninstall(id)).notice,'pending');
  assert.deepEqual(state.moved,[]);
});

test('no force on machine installs, generic names, shared roots, protected or linked trees',async t=>{
  for (const changes of [{scope:'machine'},{name:'Programs'},{name:'Other'},{name:'..'}]) {
    const {service,id}=await fixture(t,changes);
    assert.ok(!(await service.scan(id)).force);
  }
  const {state,service,id,raw,paths}=await fixture(t);
  state.rows.push({...raw,key:'hidden',hidden:true,name:'Other',location:path.join(paths.install,'other')});
  assert.ok(!(await service.scan(id)).force);
  state.rows.pop();
  state.locked=[paths.install];
  assert.ok(!(await service.scan(id)).force);
  state.locked=[];
  fs.symlinkSync(paths.local,path.join(paths.install,'linked'),'junction');
  assert.ok(!(await service.scan(id)).force);
  assert.deepEqual(state.moved,[]);
});

test('forged, preview, modified and expired tokens fail closed',async t=>{
  const {state,service,id,paths,put}=await fixture(t);
  assert.equal((await service.scan('bogus')).error,'stale');
  assert.equal((await service.force(id,paths.install)).error,'stale');
  const review=await service.scan(id);
  assert.equal((await service.force(id,review.items[1].token)).error,'stale');
  const scan=await service.scan(id);
  put(path.join(paths.install,'other.txt'));
  assert.equal((await service.force(id,scan.force)).error,'stale');
  const fresh=await service.scan(id);
  state.time=610000;
  assert.equal((await service.force(id,fresh.force)).error,'stale');
  assert.deepEqual(state.moved,[]);
});

test('new or changed registrations invalidate previous consent',async t=>{
  const {service,id,raw,state}=await fixture(t);
  const scan=await service.scan(id);
  raw.version='2.0';
  assert.equal((await service.force(id,scan.force)).error,'stale');
  assert.equal((await service.uninstall(id)).error,'stale');
  state.rows=[];
  const removed=await service.scan(id);
  state.rows=[raw];
  assert.equal((await service.recycle(id,[removed.items[0].token])).error,'stale');
  assert.deepEqual(state.moved,[]);
});

test('active apps, failed trash and failed registration cleanup report separate outcomes',async t=>{
  const {service,id,state,paths,io}=await fixture(t);
  const force=async()=>service.force(id,(await service.scan(id)).force);
  state.active=[`"${paths.install}\\studio.exe" --service`];
  assert.equal((await force()).error,'running');
  state.active=[];
  const trash=io.trash;
  io.trash=async()=>{throw Error('locked');};
  assert.equal((await force()).error,'denied');
  assert.ok(state.rows.length && !state.moved.length);
  io.trash=trash;
  io.forget=async()=>{throw Error('denied');};
  const result=await force();
  assert.equal(result.notice,'orphan');
  assert.equal(result.installed,true);
  assert.ok(result.items.every(i=>i.locked));
});

test('locks partial scans, new exclusions and same-name sibling installs',async t=>{
  const {service,id,state,raw,paths}=await fixture(t);
  state.rows=[];
  const result=await service.scan(id);
  state.locked=[paths.roaming];
  const token=result.items.find(i=>i.kind==='roaming').token;
  assert.equal((await service.recycle(id,[token])).error,'stale');
  fs.symlinkSync(paths.roaming,path.join(paths.local,'link'),'junction');
  assert.ok((await service.scan(id)).items.find(i=>i.kind==='local').locked);
  state.rows=[{...raw,key:'second'}];
  assert.ok((await service.scan(id)).items.every(i=>i.locked));
  assert.deepEqual(state.moved,[]);
});

test('review survives refresh after Windows Settings removal and checks publisher subfolders',async t=>{
  const {service,id,raw,state,paths,put}=await fixture(t,{command:'unsupported'});
  const nested=path.join(path.dirname(paths.low),raw.publisher,raw.name);
  put(path.join(nested,'preferences'));
  put(path.join(path.dirname(nested),'Another App','file'));
  assert.equal((await service.uninstall(id)).notice,'settings');
  state.rows=[];
  const [entry]=(await service.list()).items;
  assert.ok(entry.removed);
  assert.equal((await service.scan(id)).error,'stale');
  const scan=await service.scan(entry.id);
  assert.ok(scan.items.find(i=>i.dir===nested && !i.locked));
  assert.equal(scan.items.length,6);
  assert.deepEqual(state.moved,[]);
});

test('a later failed move reports partial success and never retries automatically',async t=>{
  const {service,id,io,state,paths}=await fixture(t);
  state.rows=[];
  const scan=await service.scan(id);
  const tokens=scan.items.filter(i=>['roaming','local'].includes(i.kind)).map(i=>i.token);
  const trash=io.trash;
  io.trash=async p=>{ if (p===paths.local) throw Error('in use'); await trash(p); };
  assert.equal((await service.recycle(id,tokens)).error,'partial');
  assert.deepEqual(state.moved,[paths.roaming]);
  assert.equal((await service.recycle(id,tokens)).error,'stale');
  assert.ok(fs.existsSync(paths.local));
});

test('self, hidden and non-removable entries stay off the list',async t=>{
  for(const props of [{name:'DiskWarden 2.2.0'},{hidden:true},{command:''}]) {
    assert.equal((await fixture(t,props)).item,undefined);
  }
});
