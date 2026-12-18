'use strict';
// Exercise the real Tauri/WebView2 executable, never a regular desktop profile.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {spawn}=require('node:child_process');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const {once}=require('node:events');
const {setTimeout:wait}=require('node:timers/promises');
const WebSocket=require('ws');
async function check(){
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'dw-preview-'));
  const fixture=path.join(root,'Example');
  const output=path.resolve('dist','preview-check');
  let child,ws;
  try{
    await fs.mkdir(output,{recursive:true});
    const file=async(name,content)=>{
      const p=path.join(fixture,name);
      await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,content);
    };
    const payload=Buffer.alloc(3*1024*1024,3);
    await file('Models/samples/a.bin',payload);
    await file('Models/samples/b.bin',payload);
    await file('Studio/Render/output.mp4',Buffer.alloc(6*1024*1024));
    await file('Studio/Render/scene.blend',Buffer.alloc(2*1024*1024));
    await file('Projects/web/node_modules/app/index.js',Buffer.alloc(4*1024*1024,1));
    await file('Images/Archive/photos.zip',Buffer.alloc(5*1024*1024));
    await file('Work/backup.txt',Buffer.alloc(1024*1024));
    const server=net.createServer();
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const host='127.0.0.1:'+server.address().port;
    server.close();await once(server,'close');
    const installed=process.argv.includes('--installed');
    const packaged=process.argv.includes('--packaged');
    const folder=installed?process.env.DW_INSTALLED_ROOT:'dist/win-unpacked';
    const exe=installed||packaged?path.resolve(folder,'resources/preview/diskwarden-preview.exe'):
      path.resolve('desktop/target/preview/diskwarden-preview.exe');
    if(installed)assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
    const local=path.join(root,'local');
    for(const [dir,bytes] of [['D3DSCache',8192],['npm-cache',4096],['pip/cache',2048]]){
      await fs.mkdir(path.join(local,dir),{recursive:true});
      await fs.writeFile(path.join(local,dir,'cache.dat'),Buffer.alloc(bytes));
    }
    const env={...process.env,LOCALAPPDATA:local,WEBVIEW2_USER_DATA_FOLDER:path.join(root,'webdata'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+host.split(':')[1]+' --remote-debugging-address=127.0.0.1 --disable-gpu --disable-background-timer-throttling'};
    child=spawn(exe,['--verify-hidden','--verify-reopen','--open',fixture],{env,windowsHide:true,stdio:['ignore','ignore','inherit']});
    const started=Date.now();
    let page;
    for(let i=0;i<150;i++){
      if(child.exitCode!=null)throw Error('Preview exited '+child.exitCode);
      const pages=await fetch('http://'+host+'/json/list',{signal:AbortSignal.timeout(750)}).then(r=>r.json()).catch(()=>[]);
      page=pages.find(p=>p.type==='page' && /^https?:\/\/tauri\.localhost\//.test(p.url));
      if(page)break;
      await wait(180);
    }
    assert.ok(page,'no preview page on loopback');
    const url=new URL(page.webSocketDebuggerUrl);
    assert.equal(url.host,host);
    ws=new WebSocket(url);
    await once(ws,'open');
    let seq=0;
    const pending=new Map();
    ws.on('message',bytes=>{
      const m=JSON.parse(bytes.toString());
      if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}
      if(m.method==='Runtime.exceptionThrown')console.error('JS exception',m.params.exceptionDetails.exception?.description?.slice(0,340));
    });
    const send=(method,params={})=>new Promise((resolve,reject)=>{
      const id=++seq;
      const timer=setTimeout(()=>reject(Error('timeout '+method)),15000);
      pending.set(id,res=>{clearTimeout(timer);if(res.error)reject(Error(res.error.message));else resolve(res.result);});
      ws.send(JSON.stringify({method,id,params}));
    });
    const ev=async expression=>{
      const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
      return r.result.value;
    };
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride',{width:1100,height:750,deviceScaleFactor:1,mobile:false});
    const until=async expression=>{
      for(let i=0;i<100;i++){if(await ev(expression))return;await wait(90);}
      console.error(await ev('document.title'));
      throw Error('Timed out waiting for '+expression);
    };
    await until("document.body?.dataset.ready==='true' && document.querySelector('.sun-seg')");
    console.log('Tauri startup and sample analysis',Date.now()-started,'ms');
    const shot=async name=>{
      await wait(300);
      const r=await send('Page.captureScreenshot',{format:'png',fromSurface:true});
      await fs.writeFile(path.join(output,name+'.png'),Buffer.from(r.data,'base64'));
    };
    await ev("if(document.documentElement.lang!=='zh-TW')$('language').click();true");
    assert.equal(await ev("document.getElementById('anTotal').textContent"),'24.0 MiB');
    assert.equal(await ev("typeof window.dw.trashFiles"),'undefined');
    assert.ok(await ev("invoke('tree',{revision:0,target:'unknown'}).then(()=>false,()=>true)"));
    assert.ok(await ev("invoke('clean',{ids:[]}).then(()=>false,()=>true)"));
    await ev("DWAnalyze.switchTab('projects');true");
    assert.ok(await ev("document.querySelectorAll('#anProjects .an-row').length===1 && !document.querySelector('#anProjects .chk')"));
    await ev("DWAnalyze.switchTab('folders');true");
    // Publish only synthetic fixture names, independent of the OS profile.
    await ev("document.querySelectorAll('#anRecentChips .chip').forEach(el=>el.textContent='Example');true");
    await shot('analysis');
    assert.ok(await ev("invoke('inventory',{kind:'other'}).then(()=>false,()=>true)"));
    await ev("$('cacheList').click();true");
    await until("$('inventory').open && !listState.pending && listState.rows.length===3");
    assert.equal(await ev("listState.rows.reduce((n,r)=>n+r.bytes,0)"),14336);
    assert.ok(await ev("listState.rows.every(r=>Object.keys(r).sort().join(',')==='bytes,files,id,partial')"));
    await until("document.querySelector('#inventoryRows img')?.naturalWidth>0");
    await shot('caches');
    await ev("$('filterList').value='npm'; $('filterList').dispatchEvent(new Event('input'));true");
    assert.equal(await ev("document.querySelectorAll('.inv-item').length"),1);
    await ev("$('dismissList').click();true");
    await wait(120);
    await ev("$('appList').click();true");
    await until("$('inventory').open && !listState.pending && listState.rows.length>0");
    assert.ok(await ev("listState.rows.every(r=>Object.keys(r).sort().join(',')==='name,publisher,running,scope,size,version')"));
    // Replace local inventory with fabricated examples before taking any screenshot.
    const showExamples=()=>ev(`listState.rows=['Orbit Studio','Frame Forge','Atlas Notes','Lumen Player','Sprout Editor'].map((name,i)=>({
      name,scope:i%2?'machine':'user',publisher:['Orbit','Frame','Atlas','Lumen','Sprout'][i]+' Labs',
      size:[3.5,2.7,1.2,0.8,0.3][i]*1073741824,running:i===0||i===3,version:'2.'+(6-i)+'.1'
    })); renderInventory(listState.rows);true`);
    await showExamples();
    await until("document.querySelector('#inventoryRows img')?.naturalWidth>0");
    await shot('applications');
    assert.ok(await ev("document.documentElement.scrollWidth<=innerWidth && document.querySelector('.toolbar').scrollWidth<=innerWidth"));
    await ev("$('filterScope').value='running';$('filterScope').dispatchEvent(new Event('change'));true");
    assert.equal(await ev("document.querySelectorAll('.inv-item').length"),2);
    await ev("$('dismissList').click();true");
    await wait(150);
    await ev("$('language').click();$('appList').click();true");
    await until("$('inventory').open && !listState.pending");
    await showExamples();
    await shot('applications-en');
    await ev("$('dismissList').click();true");await wait(120);
    await ev("$('cacheList').click();true");
    await until("$('inventory').open && !listState.pending && listState.rows.length===3");
    await shot('caches-en');
    await send('Emulation.setDeviceMetricsOverride',{width:950,height:640,deviceScaleFactor:1,mobile:false});
    assert.ok(await ev("document.querySelector('.toolbar').scrollWidth<=innerWidth"));
    await send('Emulation.setDeviceMetricsOverride',{width:1100,height:750,deviceScaleFactor:1,mobile:false});
    await ev("$('dismissList').click();$('language').click();true");
    await wait(150);
    console.log('Native cache and application summaries, closed command set, search and scope filter OK');
    await ev("$('mapTree').click();DWAnalyze.switchTab('dupes');$('btnFindDupes').click();true");
    await until("document.querySelectorAll('.an-dup-group').length===1 && document.querySelector('rect.sun-seg')");
    assert.equal(await ev("document.querySelectorAll('#anDupes .chk').length"),0);
    await shot('duplicates');
    await file('Studio/Render/new.mov',Buffer.alloc(2*1024*1024));
    await ev("$('language').click();$('theme').click();$('motion').click();$('scanBranch').click();true");
    await until("$('anTotal').textContent==='26.0 MiB' && $('snapFrom').options.length>0");
    await ev("DWAnalyze.switchTab('changes');true");
    assert.equal(await ev("document.documentElement.lang"),'en');
    assert.ok(await ev("document.querySelectorAll('#anChanges .an-row').length>0"));
    await ev("document.querySelectorAll('#anRecentChips .chip').forEach(el=>el.textContent='Example');document.querySelectorAll('#anChanges .an-row-sub').forEach(el=>el.textContent='Example · '+el.closest('.an-row').querySelector('.an-row-name').textContent);true");
    await shot('comparison');
    const oldId=page.id;
    await ev("setTimeout(()=>document.getElementById('minimize').click(),50);true");
    ws.terminate();
    let reopened;
    for(let i=0;i<100;i++){
      await wait(160);
      const pages=await fetch('http://'+host+'/json/list',{signal:AbortSignal.timeout(500)}).then(r=>r.json()).catch(()=>[]);
      reopened=pages.find(p=>p.type==='page' && p.id!==oldId && /^https?:\/\/tauri\.localhost\//.test(p.url));
      if(reopened)break;
    }
    assert.ok(reopened,'tray did not recreate its WebView');
    const next=new URL(reopened.webSocketDebuggerUrl);
    assert.equal(next.host,host);
    ws=new WebSocket(next);
    await once(ws,'open');
    ws.on('message',bytes=>{
      const m=JSON.parse(bytes.toString());
      if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}
    });
    await until("document.body?.dataset.ready && document.getElementById('anTotal').textContent==='26.0 MiB' && document.getElementById('snapFrom').options.length>0");
    assert.equal(await ev('document.documentElement.lang'),'en');
    console.log('Tray destroyed the previous webview and restored both snapshots in a new one');
    const children=await fs.readdir(path.join(fixture,'Models','samples'));
    assert.deepEqual(children.sort(),['a.bin','b.bin']);
    console.log('Preview verified: language, theme, read-only commands, treemap, duplicates, snapshot change and file preservation');
  }finally{
    ws?.terminate();
    if(child && child.exitCode==null){const closed=once(child,'exit');child.kill();await closed;}
    const actual=await fs.realpath(root);
    if(actual===root && path.dirname(actual)===parent && /^dw-preview-[\w-]+$/.test(path.basename(actual)))
      await fs.rm(actual,{recursive:true,force:true,maxRetries:6,retryDelay:250});
  }
}
check().catch(e=>{console.error(e);process.exitCode=1;});
