'use strict';
const {spawn,execFileSync}=require('node:child_process');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {once}=require('node:events');
const {setTimeout:wait}=require('node:timers/promises');
const assert=require('node:assert/strict');
const WebSocket=require('ws');
const electron=require('electron');
const long=process.argv.includes('--tray'),startup=process.argv.includes('--startup');
const sessions=[];
const reused=process.argv.includes('--repeat-profile')&&startup;
const median=vals=>{
  const sorted=vals.slice().sort((a,b)=>a-b),m=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[m]:(sorted[m-1]+sorted[m])/2;
};
async function stop(s){
  if(s.child.exitCode==null && !s.child.killed){
    const closed=once(s.child,'exit');s.child.kill();await closed;
  }
}
async function launch(root,kind,round){
  const server=net.createServer();
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=server.address().port;
  server.close();await once(server,'close');
  const host='127.0.0.1:'+port,profile=path.join(root,kind+'-'+(reused?'warm':round));
  await fs.mkdir(profile,{recursive:true});
  const sample=path.join(root,'demo');
  const args=['--disable-gpu','--remote-debugging-port='+port,'--remote-debugging-address=127.0.0.1','--disable-background-timer-throttling'];
  const env={...process.env,WEBVIEW2_USER_DATA_FOLDER:profile,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:args.join(' '),
    DW_BENCH_FIXTURE:sample,DW_BENCH_PROFILE:profile};
  delete env.ELECTRON_RUN_AS_NODE;
  const begin=performance.now();
  const child=kind==='tauri'?spawn(path.resolve('desktop/target/preview/diskwarden-preview.exe'),['--verify-hidden','--open',sample],{env,windowsHide:true,stdio:'ignore'}):
    spawn(electron,['scripts/benchmark-shell.cjs','--user-data-dir='+profile,...args],{env,windowsHide:true,stdio:'ignore'});
  const session={kind,round,child,pid:child.pid,profile};sessions.push(session);
  let page;
  while(performance.now()-begin<20000){
    if(child.exitCode!==null)throw Error(kind+' exited '+child.exitCode);
    const pages=await fetch('http://'+host+'/json/list',{signal:AbortSignal.timeout(800)}).then(r=>r.json()).catch(()=>[]);
    page=pages.find(p=>p.type==='page' && (kind==='tauri'?/^https?:\/\/tauri\.localhost\//.test(p.url):p.url.endsWith('desktop/web/index.html')));
    if(page)break;
    await wait(20);
  }
  const pageMs=Math.round(performance.now()-begin);
  assert.ok(page,kind+' failed to start');
  assert.equal(new URL(page.webSocketDebuggerUrl).host,host);
  const ws=new WebSocket(page.webSocketDebuggerUrl);
  try{
    await once(ws,'open');
    let id=0;
    async function ev(expression){
      const pending=once(ws,'message',{signal:AbortSignal.timeout(5000)});
      ws.send(JSON.stringify({id:++id,method:'Runtime.evaluate',params:{expression,returnByValue:true}}));
      const msg=JSON.parse((await pending)[0].toString());
      assert.equal(msg.id,id);
      return msg.result?.result?.value;
    }
    let ready;
    while(performance.now()-begin<20000){
      ready=await ev("document.body?.dataset.ready && !!document.querySelector('.sun-seg') && document.getElementById('anTotal').textContent");
      if(ready)break;
      await wait(20);
    }
    assert.ok(ready,kind+': '+await ev('document.body.innerText.slice(0,280)'));
    session.startMs=Math.round(performance.now()-begin);session.total=ready;
    if(process.env.DW_TIMING) {
      const perf=await ev(`(()=>{const nav=performance.getEntriesByType('navigation')[0];const r=n=>Math.round(n);return {ttfb:r(nav.responseStart),dom:r(nav.domContentLoadedEventEnd),load:r(nav.loadEventEnd),total:r(performance.now()),milestones:performance.getEntriesByType('mark').map(e=>[e.name,r(e.startTime)]),resources:performance.getEntriesByType('resource').map(e=>[e.name.split('/').pop(),r(e.startTime),r(e.responseEnd)])}})()`);
      console.log(JSON.stringify({kind,round,pageMs,ready:session.startMs,...perf}));
    }
    if(!startup)await ev("setTimeout(()=>document.getElementById('minimize').click(),50);true");
  }finally{ws.terminate();}
  console.log('Ready',kind,round,session.startMs,session.total);
  return session;
}
// Only aggregate fields of the benchmark processes leave PowerShell.
function sample(){
  const ids=sessions.map(s=>s.pid);
  const command=`$list=Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,PrivatePageCount,KernelModeTime,UserModeTime,ReadTransferCount
  $data=foreach ($rootId in @(${ids.join(',')})){
    $matched=@($rootId)
    do{
      $kids=@($list|Where-Object {$matched -contains $_.ParentProcessId -and $matched -notcontains $_.ProcessId}|ForEach-Object ProcessId)
      $matched+=$kids
    }while($kids.Count -gt 0)
    $bytes=0L;$cpu=0L;$read=0L;$n=0
    foreach ($p in $list){if($matched -contains $p.ProcessId){$bytes+=[long]$p.PrivatePageCount;$cpu+=[long]$p.KernelModeTime+[long]$p.UserModeTime;$read+=[long]$p.ReadTransferCount;$n++}}
    [pscustomobject]@{n=$n;bytes=$bytes;cpu=$cpu;read=$read}
  }
  ConvertTo-Json -InputObject @($data) -Compress`;
  const result=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true,timeout:25000}));
  result.forEach((row,index)=>{
    const {child}=sessions[index];assert.equal(child.exitCode,null);
    assert.ok(row.n>0&&row.bytes>0);
  });
  return result;
}
async function main(){
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'dw-perf4-'));
  try{
    for(let i=0;i<8;i++){
      const dir=path.join(root,'demo','sample'+i);
      await fs.mkdir(dir,{recursive:true});
      await Promise.all(Array.from({length:16},(_,k)=>fs.writeFile(path.join(dir,k+'.bin'),Buffer.alloc(256))));
    }
    for(let n=0;n<(long?3:startup?20:1);n++){
      for(const kind of n%2?['tauri','electron']:['electron','tauri']){
        const s=await launch(root,kind,n);
        if(startup){await stop(s);if(reused)await wait(400);}
      }
    }
    assert.ok(sessions.every(s=>s.total===sessions[0].total));
    if(startup){
      for(const kind of ['electron','tauri']){
        const ms=sessions.filter(s=>s.kind===kind).map(s=>s.startMs).sort((a,b)=>a-b);
        console.log(JSON.stringify({kind,ms,median:median(ms),p95:ms[18]}));
      }
      return;
    }
    await wait(5000);
    const at=Date.now(),samples=[];
    // Three independent pairs overlap the same 30-minute idle period. Each
    // has its own user profile and processes. Report the number of processes.
    for(let step=0;step<=(long?30:1);step++){
      await wait(Math.max(0,at+step*(long?60000:2000)-Date.now()));
      const rows=sample();
      samples.push(rows);
      console.log(step,rows.map(r=>[r.n,Math.round(r.bytes/1048576)]));
      if(long)await fs.writeFile('dist/tray-benchmark.json',JSON.stringify({elapsedMs:Date.now()-at,kinds:sessions.map(s=>s.kind),samples}));
    }
    const summary=sessions.map((s,i)=>{
      const first=samples[0][i],last=samples.at(-1)[i];
      return {kind:s.kind,round:s.round,privateMiB:median(samples.map(m=>m[i].bytes))/1048576,cpuMs:(last.cpu-first.cpu)/10000,read:last.read-first.read};
    });
    console.log(JSON.stringify({duration:Date.now()-at,summary}));
  }finally{
    await Promise.all(sessions.map(stop));
    const dir=await fs.realpath(root);
    if(dir===root&&path.dirname(dir)===parent&&/^dw-perf4-[\w-]+$/.test(path.basename(dir)))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:300});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
