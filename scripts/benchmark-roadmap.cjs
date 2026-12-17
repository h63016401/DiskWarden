'use strict';
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const {analyze,findDuplicates}=require('../src/main/analyzer');
const median=values=>values.slice().sort((a,b)=>a-b)[Math.floor(values.length/2)];
async function synthetic(run){
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'dw-bench4-'));
  try{await run(root);}
  finally{
    const dir=await fs.realpath(root);
    assert.ok(dir===root && path.dirname(dir)===parent && /^dw-bench4-[\w-]+$/.test(path.basename(dir)));
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}
async function compare(){
  await synthetic(async root=>{
    const paths=[],size=1048576;
    for(let i=0;i<32;i++){
      const buf=Buffer.alloc(size,42);
      buf.writeUInt32LE(i%16,size-4);
      const p=path.join(root,i+'.tmp');paths.push(p);
      await fs.writeFile(p,buf);
    }
    const elapsed=[];
    for(let i=0;i<6;i++){
      const start=performance.now();
      const r=await findDuplicates([[size,paths]]);
      if(i)elapsed.push(Math.round(performance.now()-start));
      assert.equal(r.groups.length,16);assert.equal(r.wasted,16*size);
    }
    console.log(JSON.stringify({duplicatesMs:median(elapsed),elapsed,groups:16}));
  });
  if(process.argv.includes('--hash-only')) return;
  for(const dirs of [1,32,512]) await synthetic(async root=>{
    const per=4096/dirs;
    for(let i=0;i<dirs;i++){
      const dir=path.join(root,'folder-'+i);
      await fs.mkdir(dir);
      for(let j=0;j<per;j+=32) await Promise.all(Array.from({length:Math.min(per-j,32)},(_,k)=>fs.writeFile(path.join(dir,(j+k)+'.tmp'),'DW')));
    }
    const times={node:[],rust:[]},first={node:[],rust:[]};
    for(let round=0;round<6;round++){
      for(const mode of round%2?['node','rust']:['rust','node']){
        let branch;
        const start=performance.now();
        const result=await analyze(root,{native:mode==='rust',onProgress:p=>{if(p.branch&&!branch)branch=performance.now()-start;}});
        const duration=performance.now()-start;
        if(mode==='rust') assert.equal(result.stats.engine,'rust');
        assert.equal(result.stats.files,4096);assert.equal(result.stats.bytes,8192);assert.equal(result.stats.dirs,dirs+1);assert.equal(result.root.partial,false);
        if(round){times[mode].push(Math.round(duration));first[mode].push(Math.round(branch));}
      }
    }
    console.log(JSON.stringify({dirs,per,node:median(times.node),rust:median(times.rust),first:median(first.rust),times}));
  });
}
compare().catch(err=>{console.error(err);process.exitCode=1;});
