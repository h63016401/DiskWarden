'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const { parseDockerSize }=require('../src/main/util');
const { cacheUsage }=require('../src/main/scanner');
const { standardUsage }=require('../src/main/insights');

test('Docker CLI uses decimal sizes, binary units are explicit',()=>{
  assert.equal(parseDockerSize('1.2GB (24%)'),1200000000);
  assert.equal(parseDockerSize('1.5 KiB'),1536);
  assert.equal(parseDockerSize('42B'),42);
  for (const s of ['N/A','1.2.3GB','-1KiB',null,'---']) assert.equal(parseDockerSize(s),0);
});
test('cache estimate uses only the reclaimable share and never exceeds the total',()=>{
  assert.deepEqual(cacheUsage({Size:'5GB',Reclaimable:'800MB (16%)'}),{total:5000000000,reclaimable:800000000});
  for (const r of ['0B (0%)','unknown',undefined]) assert.equal(cacheUsage({Size:'5GB',Reclaimable:r}).reclaimable,0);
  assert.equal(cacheUsage({Size:'1GB',Reclaimable:'2GB'}).reclaimable,1000000000);
});
test('growth monitoring keeps the physical total when no cache can be reclaimed',()=>{
  const stats={buildCache:2e9,buildCacheReclaimable:0};
  assert.deepEqual(standardUsage([],stats),{'docker.buildcache':2e9});
});
