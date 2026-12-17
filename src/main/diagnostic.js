'use strict';
const {WIN_TARGETS}=require('./scanner');
const os=require('node:os');
const targets=new Set([...WIN_TARGETS.map(t=>t.id),'docker.buildcache','docker.images.unused',
  'docker.volumes.orphan','docker.containers.stopped']);
const reasons=new Set(['manual','scan','busy','replaced','expired','scope','policy','protected','changed',
  'partial','limit','disagreement','denied','running','stale','unavailable','failed','locked','unexpected','refresh']);
const operations=new Set(['scan','measure','cleanup','compact','general','analysis','apps','ai','watch']);
const count=n=>Number.isSafeInteger(n)&&n>=0?Math.min(n,999999):0;
function target(id){
  if(targets.has(id)) return id;
  if(typeof id==='string' && id.startsWith('vhdx:')) return 'vhdx';
  if(typeof id==='string' && id.startsWith('docker.image:')) return 'docker.image';
  return 'other';
}

// Construct from enumerated fields only. Never include raw exception strings,
// file names, environment variables, logs, host identity or image IDs.
const events=new Set(['scan.start','scan.done','scan.failed','measure.start','measure.done','measure.limit','measure.failed',
  'cleanup.confirm','cleanup.done','cleanup.partial','cleanup.failed','compact.confirm','compact.done','compact.failed','general.failed','retry','analysis.failed','apps.failed','ai.failed','watch.failed','ai.confirm']);
const categories=new Set(['access','busy','missing','space','timeout','io','other']);
function timeline(input){
  if(!Array.isArray(input)) return [];
  return input.slice(-8).filter(e=>events.has(e?.event)).map(e=>{
    const elapsed=Number.isSafeInteger(e.age)&&e.age>=0?Math.min(e.age,3600):0;
    return '-'+elapsed+'s '+e.event+(reasons.has(e.reason)?' / '+e.reason:'')+(categories.has(e.code)?' / '+e.code:'');
  });
}
function draft(input,version,lang='en'){
  const phase=operations.has(input?.operation)?input.operation:'general';
  const reason=reasons.has(input?.reason)?input.reason:'manual';
  const ids=Array.isArray(input?.ids)?[...new Set(input.ids.slice(0,10).map(target))]:[];
  const zh=lang==='zh-TW';
  const title='[DiskWarden '+version+'] '+phase+' / '+reason;
  const log=timeline(input?.events);
  const engine=phase==='analysis'?require('./native').engine():'unknown';
  const body=[
    'Windows '+os.release()+' '+process.arch,
    ...(engine==='unknown'?[]:[(zh?'分析引擎　':'Analysis engine · ')+(engine==='rust'?'Rust · protocol 2':engine)]),
    (zh?'受影響項目　':'Affected targets · ')+(ids.join(', ')||'—'),
    (zh?'選取項目　':'Selected items · ')+count(input?.selected),
    (zh?'跳過項目　':'Skipped items · ')+count(input?.skippedItems),
    (zh?'失敗項目　':'Failed items · ')+count(input?.failed),
    (zh?'變動或消失的檔案　':'Changed or missing files · ')+count(input?.changed),
    (zh?'使用中或無法存取的檔案　':'Busy or inaccessible files · ')+count(input?.locked),
    ...(log.length?['',zh?'操作紀錄（距問題發生秒數）':'Activity log (seconds before event)',...log]:[])
  ].join('  \n');
  const url=new URL('https://github.com/h63016401/DiskWarden/issues/new');
  url.searchParams.set('title',title);
  url.searchParams.set('body',body);
  return {text:title+'\n\n'+body,url:url.href};
}
module.exports={draft};
