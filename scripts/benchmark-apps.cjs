'use strict';
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const io=require('../src/main/windows-apps').windowsApps();
const key=row=>row.scope+'\\'+row.key;
async function run(){
  const ms={powershell:[],rust:[]};
  let count=0;
  for(let round=0;round<6;round++){
    const result={};
    const order=round%2?['powershell','rust']:['rust','powershell'];
    for(const engine of order){
      const at=performance.now();
      const rows=await (engine==='rust'?io.listNative():io.read());
      const elapsed=Math.round(performance.now()-at);
      assert.ok(Array.isArray(rows)&&rows.length>0,'inventory unavailable');
      if(round)ms[engine].push(elapsed);
      result[engine]=new Map(rows.map(row=>[key(row),row]));
      assert.equal(result[engine].size,rows.length);
    }
    count=result.rust.size;
    assert.equal(count,result.powershell.size,'registry changed during measurement');
    for(const [id,row] of result.rust){
      const legacy=result.powershell.get(id);
      assert.ok(legacy&&Object.keys(row).length===Object.keys(legacy).length&&
        Object.keys(row).every(k=>row[k]===legacy[k]),'different registration data');
    }
  }
  const median=values=>values.slice().sort((a,b)=>a-b)[2];
  console.log(JSON.stringify({count,ms,medianMs:{rust:median(ms.rust),powershell:median(ms.powershell)}}));
}
run().catch(err=>{console.error(err.message);process.exitCode=1;});
