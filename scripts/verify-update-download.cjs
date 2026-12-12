// Run the real Electron network client and SHA-512 verification against a
// loopback fixture. Intercept the OS handoff so no installer is ever launched.
'use strict';
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const root = fs.mkdtempSync(path.join(os.tmpdir(),'dw-updater-'));
app.setPath('userData',root);
app.setVersion('2.0.0-beta.1');
const { createUpdates } = require('../src/main/updates');
const { NsisUpdater } = require('electron-updater');
const name='DiskWarden-Setup-2.0.0.exe';
const body=Buffer.from('DiskWarden verification fixture only');
const hash=algo=>createHash(algo).update(body).digest(algo==='sha512'?'base64':'hex');
const record={url:name,sha512:hash('sha512'),size:body.length};
const metadata={version:'2.0.0',path:name,files:[record],sha512:record.sha512};
const list=async()=>[{tag_name:'v2.0.0',prerelease:false,assets:[
  {name,state:'uploaded',size:body.length,digest:'sha256:'+hash('sha256')},
  {name:'latest.yml',state:'uploaded'},
]}];
let corrupt=true;
let requests=0;
const server=http.createServer((req,res)=>{
  if (req.url.split('?')[0]==='/latest.yml') return res.end(JSON.stringify(metadata));
  if (req.url==='/'+name) {
    requests++;
    res.setHeader('Content-Length',body.length);
    return res.end(corrupt?Buffer.alloc(body.length):body);
  }
  res.writeHead(404).end();
});

app.whenReady().then(async()=>{
  let code=1;
  try {
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    const cfg=path.join(root,'update.yml');
    fs.writeFileSync(cfg,'updaterCacheDirName: cache\n');
    const calls=[];
    const updater=createUpdates({
      current:app.getVersion(), installed:true, list, isBusy:()=>false, onStatus:()=>{},
      client:()=>{
        const u=new NsisUpdater();
        u.logger=null;
        u.forceDevUpdateConfig=true;
        Object.defineProperty(u.app,'baseCachePath',{value:root});
        u.updateConfigPath=cfg;
        u.setFeedURL({provider:'generic',url:`http://127.0.0.1:${server.address().port}/`});
        u.quitAndInstall=(...args)=>calls.push(args);
        return u;
      },
    });
    const {latest}=await updater.check();
    assert.equal(requests,0);
    assert.equal((await updater.install(latest)).phase,'failed');
    assert.deepEqual(calls,[]);
    assert.equal(requests,1);
    corrupt=false;
    assert.equal((await updater.install(latest)).phase,'restarting');
    assert.deepEqual(calls,[[true,true]]);
    assert.equal(requests,2);
    console.log('Electron verified the download, rejected the corrupt installer and requested one restart.');
    code=0;
  } catch(e) { console.error(e); }
  finally {
    server.close();
    const cache=path.join(root,'cache');
    if (path.dirname(root)===os.tmpdir() && path.basename(root).startsWith('dw-updater-')) {
      fs.rmSync(cache,{recursive:true,force:true});
    }
    app.exit(code);
  }
});
