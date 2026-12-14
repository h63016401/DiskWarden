'use strict';
// Windows-only local microbenchmark. Never walks a real cache.
const fs=require('node:fs/promises');
const assert=require('node:assert/strict');
const os=require('node:os');
const path=require('node:path');
const {measureTarget,sampleWindows}=require('../src/main/scanner');
const {sample}=require('../src/main/storage-watch');
const {analyze}=require('../src/main/analyzer');

async function run(){
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'dw-bench-'));
  const spec={id:'win.temp.user',risk:'safe',dir:root};
  const times={full:[],summary:[],nodeAnalysis:[],nativeAnalysis:[]};
  const actions={
    full:async()=>(await measureTarget(spec)).size,
    summary:async()=>{
      const samples=await sampleWindows([spec]);
      assert.ok(samples.has(root));
      return (await measureTarget(spec,{samples})).size;
    },
    nodeAnalysis:async()=>(await analyze(root,{native:false})).stats.bytes,
    nativeAnalysis:async()=>(await analyze(root)).stats.bytes,
  };
  try{
    for(let i=0;i<32;i++){
      const dir=path.join(root,'folder-'+i);
      await fs.mkdir(dir);
      for(let j=0;j<128;j+=32)
        await Promise.all(Array.from({length:32},(_,k)=>fs.writeFile(path.join(dir,(j+k)+'.tmp'),'DW')));
    }
    assert.equal((await sample([root]))[0].files,4096);
    for(let round=0;round<5;round++){
      const keys=Object.keys(times);
      if(round%2) keys.reverse();
      for(const key of keys){
        const start=performance.now();
        assert.equal(await actions[key](),8192);
        times[key].push(Math.round(performance.now()-start));
      }
    }
    console.log(JSON.stringify({files:4096,medianMs:Object.fromEntries(
      Object.entries(times).map(([k,v])=>[k,v.sort((a,b)=>a-b)[2]]))}));
  }finally{
    const dir=await fs.realpath(root);
    assert.ok(dir===root && path.dirname(dir)===parent && /^dw-bench-[\w-]+$/.test(path.basename(dir)));
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  }
}
run().catch(err=>{console.error(err);process.exitCode=1;});
