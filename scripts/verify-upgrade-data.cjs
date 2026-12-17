'use strict';
// Windows fixture only. The test uses Electron's genuine encrypted storage
// implementation with an isolated profile and an in-memory registry adapter.
const {app,safeStorage}=require('electron');
const fs=require('node:fs');
const fsp=fs.promises;
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {recovery}=require('../src/main/recovery');
const {createHash}=require('node:crypto');
const parent=fs.realpathSync(os.tmpdir());
const root=fs.mkdtempSync(path.join(parent,'dw-upgrade-'));
app.setPath('userData',root);
app.whenReady().then(async()=>{
  let exit=1;
  const dir=path.join(root,'Example');
  const vault=path.join(root,'DiskWarden-Recovery');
  const index=path.join(vault,'index.dat');
  const snapshot=async p=>{
    const bytes=await fsp.readFile(path.join(p,'sample.bin'));
    return {size:bytes.length,files:1,stamp:createHash('sha256').update(bytes).digest('hex')};
  };
  const physical=async p=>{
    assert.ok(p===root || p.startsWith(root+path.sep));
    assert.equal(await fsp.realpath(p),p);
  };
  const values=[{name:'DisplayName',kind:'String',value:'Example 3.7.0'}];
  let restored=0;
  const open=()=>recovery({
    vault,open:b=>safeStorage.decryptString(b),seal:s=>safeStorage.encryptString(s),
    backup:async()=>values,read:async()=>[],protection:()=>()=>false,
    restore:async(_entry,p,data)=>{assert.equal(p,dir);assert.deepEqual(data,values);restored++;}
  },{snapshot,physical,allowed:r=>r.dir===dir});
  try{
    assert.ok(safeStorage.isEncryptionAvailable());
    await fsp.mkdir(dir);
    await fsp.writeFile(path.join(dir,'sample.bin'),'test-only');
    await open().hold({dir,name:'Example',kind:'installation',snap:await snapshot(dir),entry:{key:'Example',scope:'user'}});
    const old=path.join(root,'old-profile'),copy=path.join(root,'new-profile');
    const {audit,rehearse}=require('../src/main/profile-audit');
    const decrypt=bytes=>safeStorage.decryptString(bytes);
    await fsp.mkdir(path.join(old,'snapshots'),{recursive:true});
    const metadata={
      'settings.json':{language:'zh-TW',recentRoots:[dir]},
      'history.json':[{at:123,letter:'C:',free:42,total:100}],
      'cleans.json':[{at:123,freed:17}],
      'folders.json':[{path:dir,samples:[{at:123,size:64}]}],
      'growth.json':{standard:[],ai:[],sent:{}},
    };
    const key=createHash('sha256').update(JSON.stringify(['123',dir.toLowerCase()])).digest('hex');
    metadata[path.join('snapshots',key+'.json')]=[{id:'fixture',at:123,volume:'123',root:{path:dir,size:42,children:[]}}];
    for(const [file,data] of Object.entries(metadata))await fsp.writeFile(path.join(old,file),JSON.stringify(data));
    const warning=await audit(old,vault,decrypt);
    assert.equal(warning.status,'restore');assert.equal(warning.held,1);
    assert.ok(!JSON.stringify(warning).includes(dir));
    await assert.rejects(rehearse(old,vault,decrypt,copy),/not ready/);
    const payload=await fsp.readFile(index);
    assert.ok(!payload.includes('Example'));
    const [rec]=(await open().report()).records;
    assert.equal(rec.status,'held');
    const corrupt=Buffer.from(payload);corrupt[corrupt.length-1]^=1;
    await fsp.writeFile(index,corrupt);
    await assert.rejects(open().report());
    assert.equal((await audit(old,vault,decrypt)).status,'blocked');
    assert.equal(fs.existsSync(dir),false);
    await fsp.writeFile(index,payload);
    assert.equal((await open().finish(rec.id,'restore')).notice,'restored');
    assert.equal(restored,1);
    assert.equal(await fsp.readFile(path.join(dir,'sample.bin'),'utf8'),'test-only');
    assert.equal((await open().finish(rec.id,'restore')).error,'stale');
    assert.equal((await audit(old,vault,decrypt)).status,'checked');
    const copied=await rehearse(old,vault,decrypt,copy);
    assert.equal(copied.files,6);assert.equal(copied.snapshots,1);
    for(const [file,data] of Object.entries(metadata)){
      for(const dest of [old,copy])assert.deepEqual(JSON.parse(await fsp.readFile(path.join(dest,file),'utf8')),data);
    }
    await assert.rejects(rehearse(old,vault,decrypt,copy),/destination/);
    await fsp.writeFile(path.join(old,'snapshots',key+'.json'),'bad');
    assert.equal((await audit(old,vault,decrypt)).status,'blocked');
    console.log('Isolated settings, history and snapshot staging verified. Invalid input and repeat import blocked.');
    console.log('Encrypted recovery round-trip and rejection of damaged or replayed records OK');
    exit=0;
  }catch(e){console.error(e);}
  finally{
    if(await fsp.realpath(root)===root && path.dirname(root)===parent && /^dw-upgrade-[\w-]+$/.test(path.basename(root))){
      for(const p of [dir,vault,path.join(root,'old-profile'),path.join(root,'new-profile')]) if(fs.existsSync(p)&&await fsp.realpath(p)===p && path.dirname(p)===root)
        await fsp.rm(p,{recursive:true,force:true});
    }
    app.exit(exit);
  }
});
