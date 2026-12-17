'use strict';
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {Cancel,analyze,findDuplicates}=require('../src/main/analyzer');
const native=require('../src/main/native');
const report=(name,list)=>{
  const sorted=list.sort((a,b)=>a-b);
  const p95=sorted[Math.ceil(sorted.length*.95)-1];
  console.log(JSON.stringify({name,rounds:list.length,medianMs:(sorted[9]+sorted[10])/2,p95Ms:p95}));
  assert.ok(p95<1000,'Cancellation exceeded one second');
};
async function run(){
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'dw-interrupt-'));
  try{
    const file=path.join(root,'large.bin');
    await fs.writeFile(file,'test');
    const size=256*1024*1024;
    await fs.truncate(file,size);
    const peer=path.join(root,'copy.bin');
    await fs.writeFile(peer,'test');
    await fs.truncate(peer,size);
    for(let n=0;n<32;n++){
      const folder=path.join(root,'folder-'+n);
      await fs.mkdir(folder);
      await Promise.all(Array.from({length:64},(_,i)=>fs.writeFile(path.join(folder,String(i)+'.txt'),'abc')));
    }
    const trees=[],hashes=[];
    for(let n=0;n<20;n++){
      const token=new Cancel();
      let at;
      const result=await analyze(root,{cancel:token,onProgress:e=>{
        if(!at&&e.branch){at=performance.now();token.cancel();}
      }});
      assert.ok(result.stats.cancelled && result.stats.engine==='rust'&&at);
      trees.push(Math.ceil(performance.now()-at));
      const cancel=new Cancel();
      const open=native.worker;
      let timer;
      // Exercise the same cancellation path as the renderer. Start timing
      // only when the full content pass begins, after head and attribute checks.
      native.worker=(token)=>{
        const worker=open(token);
        const request=worker.request;
        worker.request=(op,fields,timeout)=>{
          if(op==='hash' && !fields.head && !timer)
            timer=setTimeout(()=>{at=performance.now();cancel.cancel();},15);
          return request(op,fields,timeout);
        };
        return worker;
      };
      try{
        const result=await findDuplicates([[size,[file,peer]]],{cancel});
        assert.ok(cancel.cancelled && result.cancelled && result.groups.length===0);
        hashes.push(Math.ceil(performance.now()-at));
      }finally{clearTimeout(timer);native.worker=open;}
    }
    report('tree',trees);
    report('hash',hashes);
  }finally{
    const dir=await fs.realpath(root);
    assert.ok(dir===root && path.dirname(dir)===parent && /^dw-interrupt-[\w-]+$/.test(path.basename(dir)));
    await fs.rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:100});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
