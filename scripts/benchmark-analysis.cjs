'use strict';
// A reproducible local benchmark. No real user folders are read.
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {analyze,Cancel}=require('../src/main/analyzer');

async function run(){
  const tmp=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(tmp,'diskwarden-bench-'));
  try {
    for(let i=0;i<100;i++){
      const dir=path.join(root,'folder-'+String(i).padStart(3,'0'));
      await fs.mkdir(dir);
      for(let j=0;j<1000;j+=50)
        await Promise.all(Array.from({length:50},(_,n)=>fs.writeFile(path.join(dir,(n+j)+'.txt'),'DW')));
      if((i+1)%20===0) console.log('Prepared',(i+1)*1000);
    }
    const start=performance.now(),base=process.memoryUsage().rss;
    let first,peak=base;
    const res=await analyze(root,{onProgress:p=>{
      if(p.branch && !first) first=performance.now()-start;
      peak=Math.max(peak,process.memoryUsage().rss);
    }});
    const duration=performance.now()-start;
    assert.equal(res.stats.files,100000);
    assert.equal(res.root.size,200000);
    const cancel=new Cancel();
    let stopped;
    const aborted=await analyze(root,{cancel,onProgress:p=>{
      if(p.branch && !stopped){stopped=performance.now();cancel.cancel();}
    }});
    const latency=performance.now()-stopped;
    console.log(JSON.stringify({files:res.stats.files,firstMs:Math.round(first),durationMs:Math.round(duration),
      peakRssMiB:Math.round(peak/1048576),rssIncreaseMiB:Math.round((peak-base)/1048576),cancelMs:Math.ceil(latency),stoppedAfter:aborted.stats.files}));
    assert.ok(first<2000 && latency<1000 && aborted.stats.cancelled);
  } finally {
    const target=await fs.realpath(root);
    if(path.dirname(target)===tmp && target===root && /^diskwarden-bench-[\w-]+$/.test(path.basename(target)))
      await fs.rm(target,{recursive:true,force:true,maxRetries:3});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
