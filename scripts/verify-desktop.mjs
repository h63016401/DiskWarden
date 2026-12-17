// Exercise the real renderer and IPC on a disposable, pre-seeded profile.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import semver from 'semver';
const profile=process.env.DW_TEST_PROFILE;
if (!profile || path.dirname(profile)!==os.tmpdir() || !path.basename(profile).startsWith('dw-verify-')) throw Error('Run via with-app');
import { WebSocket } from 'ws';

const PORT = Number(process.env.DW_CDP_PORT || 9777);

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && t.url.includes('index.html'));
if (process.argv.includes('--built') && !page?.url.includes('/app.asar/')) throw Error('Expected built renderer');
if (!page) {
  console.error('No renderer page found. Is the app running?');
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });

let id = 0;
const pending = new Map();
const logs = [];
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    logs.push(m.params.args.map((a) => a.value || a.description || '').join(' '));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    logs.push('EXCEPTION: ' + (m.params.exceptionDetails?.exception?.description || ''));
  }
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(m.error.message)) : resolve(m.result);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });

await send('Runtime.enable');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + expr.slice(0, 70));
  return r.result.value;
}

const problems = [];
const check = (name, cond, extra = '') => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) problems.push(name);
};

const click=sel=>ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const nav=v=>click(`[data-view="${v}"]`);
const until=async (expr,ms=30000)=>{
  for (const end=Date.now()+ms; Date.now()<end;) {
    if (await ev(expr)) return;
    await wait(100);
  }
  throw Error('Timeout: '+expr+' '+logs.join(' '));
};
const resize=(width,height)=>send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
const capture=async name=>{
  await wait(700);
  const {data}=await Promise.race([send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false}),
    wait(7000).then(()=>{throw Error('Screenshot timed out for '+name);})]);
  fs.writeFileSync(path.join(os.tmpdir(),'dw-ui-'+name+'.png'),Buffer.from(data,'base64'));
};
const fixture=path.join(profile,'fixture');
const fit=async label=>{
  const layout=await ev(`(()=>{ const m=document.querySelector('.main');
    const v=document.querySelector('.view.on');
    const side=document.querySelector('.side');
    return [m.scrollWidth-m.clientWidth,side.scrollHeight-side.clientHeight,v.id,v.getBoundingClientRect().bottom,innerHeight];
  })()`);
  check(label+' fits width and navigation',layout[0]===0 && layout[1]===0,JSON.stringify(layout));
  if(label.startsWith('overview')) check('All four sources visible',await ev(`$('sources').getBoundingClientRect().bottom<=innerHeight`));
};
try {
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
  await until("typeof aiView!=='undefined' && aiView.data()?.items.length && !!state.scan && !state.busy",120000);
  check('Isolated profile',await ev(`aiView.data().items.every(i=>i.path.startsWith(${JSON.stringify(fixture+path.sep)}))`));
  if(problems.length) throw Error('Refusing to run outside temporary fixture');
  check('Brand and scan header use the same loaded app icon',await ev(`[document.querySelector('.brand img'),document.querySelector('.job-title img')].every(i=>i.src.endsWith('/assets/icon.svg') && i.complete && i.naturalWidth===512)`));
  const pages=await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const tray=pages.find(p=>p.url.endsWith('/tray.html'));
  check('Tray panel available',!!tray);
  const panel=new WebSocket(tray.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{panel.once('open',resolve);panel.once('error',reject);});
  try {
    const response=new Promise(resolve=>panel.once('message',raw=>resolve(JSON.parse(raw))));
    panel.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{returnByValue:true,expression:`(()=>{
      const fit=document.body.scrollHeight<=innerHeight && document.body.scrollWidth<=innerWidth;
      const readOnly=!window.dw && !!document.getElementById('free').textContent;
      document.querySelector('[data-action="ai"]').click();
      return {fit,readOnly};
    })()`}}));
    const info=(await response).result.result.value;
    check('Tray fits and has no cleanup API',info.fit&&info.readOnly);
    await until(`state.view==='ai'`);
  } finally { panel.close(); }
  for(const [w,h] of [[1440,900],[1064,681],[924,581]]) {
    await resize(w,h);
    await nav('overview');
    await capture('overview-'+w);
    await fit('overview '+w);
    await nav('ai');
    await capture('ai-'+w);
    await fit('AI '+w);
  }
  await nav('overview');
  await click('#reportOpen');
  await until(`$('reportDialog').open`);
  check('Report previews totals without personal paths',await ev(`$('reportPreview').querySelectorAll('tbody tr').length===4 && !$('reportPreview').innerText.includes('Sample Studio')`));
  await click('#reportDialog [data-close]');
  await click('#preferencesOpen');
  await ev(`$('priority').value='ai';$('minimum').value='0';$('prefForm').requestSubmit()`);
  await until(`!$('homeOptions').open && $('adviceJump').textContent.includes('Cursor')`);
  check('Preference saved',await ev(`dw.getSettings().then(s=>s.homePriority==='ai')`));
  await click('#allAdvice');
  check('Suggestions dialog lists choices without selecting them',await ev("$('adviceList').open && $('adviceRows').children.length && state.selected.size===0"));
  await ev("$('adviceList').close()");
  await click('#adviceJump');
  check('Advice opens review without selecting or deleting',await ev(`$('inspector').open && $('aiClean').disabled`));
  await click('#drawerClose');
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true}));
    $('findInput').value='Sample Studio'; $('findInput').dispatchEvent(new Event('input'))`);
  await until(`$('findList').textContent.includes('Sample Studio')`);
  await ev(`$('findInput').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))`);
  await until(`!!$('appForce')`);
  check('Keyboard search navigates to the installed app without an uninstall',await ev(`state.view==='apps' && !$('finder').open && $('appQuery').value==='Sample Studio' && $('confirm').hidden`));
  const sample=path.join(fixture,'Programs','Sample Studio');
  const prefs=path.join(fixture,'roaming','Sample Studio');
  if (!await ev(`$('appDetail').innerText.includes(${JSON.stringify(sample)}) && $('appRows').childElementCount===1`))
    throw Error('Expected isolated app fixture');
  await fit('apps');
  await until(`document.querySelector('[data-app] img')?.naturalWidth>0`);
  check('App icon displayed in list and detail',await ev(`!!$('appDetail').querySelector('.app-tile img')`));
  await click('[data-app-tab="batch"]');
  await click('[data-app]');
  await click('#batchStart');
  await until(`!$('confirm').hidden`);
  check('Batch review shows app icon',await ev(`!!$('cBody').querySelector('img')`));
  await click('#cYes');
  await until(`!!$('batchClear')`);
  check('Cancelled queue reports result',await ev(`$('appDetail').innerText.includes('已取消')`));
  await click('[data-app-tab="orphans"]');
  await until(`$('appRows').innerText.includes('Portable Demo')`);
  await click('#appScan');
  await until(`!!document.querySelector('[data-locks]')`);
  check('Unknown orphan is read-only',await ev(`!$('appForce')&&!$('appRemove')&&!$('appRecycle')`));
  await click('[data-locks]');
  await until(`$('appDetail').innerText.includes('PID 503')`);
  await click('[data-app-tab="installed"]');
  await click('#appRemove');
  await until(`!$('confirm').hidden`);
  await click('#cYes');
  await until(`$('appMessage').textContent.includes('已取消')`);
  check('Cancelled uninstall only previews',await ev(`!document.querySelector('[data-left]') && !!$('appForce')`));
  await click('#appForce');
  await until(`!$('confirm').hidden`);
  check('Force names the exact install folder',await ev(`$('cBody').innerText.includes(${JSON.stringify(sample)})`));
  await click('#cNo');
  check('Cancel leaves program intact',fs.existsSync(path.join(sample,'Sample.exe')));
  await click('#appForce');
  await click('#cYes');
  await until(`!!$('appRecycle')`);
  check('Force removes only fixture install',!fs.existsSync(sample) && fs.existsSync(prefs));
  check('Leftovers require selection',await ev(`$('appRecycle').disabled && !document.querySelector('[data-left]:checked')`));
  await click('[data-left]');
  await click('#appRecycle');
  await until(`!$('confirm').hidden`);
  await click('#cNo');
  check('Cancel preserves settings',fs.existsSync(prefs));
  await click('#appRecycle');
  await click('#cYes');
  await until(`!$('appRecycle') && $('appMessage').textContent.includes('隔離區')`);
  check('Only confirmed settings moved',!fs.existsSync(prefs));
  await fit('leftovers');
  await click('[data-app-tab="recovery"]');
  await until(`document.querySelectorAll('[data-restore]').length===2`);
  await fit('recovery');
  await click('[data-restore]');
  await click('#cYes');
  await until(`document.querySelectorAll('[data-restore]').length===1`);
  check('Recovered settings',fs.existsSync(path.join(prefs,'config.json')));
  await click('[data-restore]');
  await click('#cYes');
  await until(`!document.querySelector('[data-restore]')`);
  check('Recovered installation',fs.existsSync(path.join(sample,'Sample.exe')));
  await click('[data-app-tab="installed"]');
  await until(`!!$('appForce')`);
  for(const v of ['docker','windows','dev','analyze','history','settings']) {
    await nav(v);
    await wait(100);
    await fit(v);
    if (v==='settings'||v==='history') await capture(v);
    if (v==='history') {
      await until(`$('historyChart').querySelector('.spark')?.getAnimations().length===0`);
      check('Completed trend is a continuous line',await ev(`getComputedStyle($('historyChart').querySelector('.spark')).strokeDasharray==='none'`));
    }
  }
  await nav('windows');
  await ev(`(()=>{
    window.demoPrior=state.scan;
    const entries=[{id:'test.partial',partial:true},{id:'test.mock',fileReview:true}];
    applyScan({...state.scan,items:entries.map(i=>({...i,nameKey:'item.win.temp.user',detailKey:'item.win.temp.user.d',
      group:'windows',risk:'safe',size:65536}))});
    state.selected.add('test.partial');
    applyScan({...state.scan});
    $('btnSelSafe').click();
    return true;
  })()`);
  check('Partial row offers measurement and stays out of bulk selection',await ev(`!document.querySelector('[data-measure]').disabled &&
    !state.selected.has('test.partial') && state.selected.has('test.mock') && !$('btnClean').disabled`));
  await click('[data-id="test.partial"]');
  check('An estimate does not show a misleading error banner',await ev(`$('banner').hidden && !state.selected.has('test.partial')`));
  await click('#btnClean');
  await until(`!$('confirm').hidden`);
  check('Review describes file-level protection',await ev(`$('cBody').textContent.includes(t('repair.scoped'))`));
  await click('#cYes');
  await until(`!$('pClose').hidden && !$('pReport').hidden`);
  check('Blocked test profile offers review and reporting without cleanup',await ev(`$('pTitle').innerText===t('repair.none') && !$('pRetry').hidden`));
  await click('#pReport');
  await until(`$('issueDialog').open && $('issueText').textContent.includes('cleanup')`);
  check('Issue preview excludes raw IDs and user locations',await ev(`!$('issueText').textContent.includes('test.mock') &&
    !$('issueText').textContent.includes('Users') && $('issueText').textContent.includes('protected') && $('issueText').textContent.includes('cleanup.confirm') && $('issueText').textContent.includes('cleanup.failed')`));
  await click('#issueClose');
  await click('#pClose');
  await ev(`state.selected.clear();applyScan(window.demoPrior);delete window.demoPrior;true`);
  await nav('settings');
  await click('#reportProblem');
  await until(`$('issueDialog').open`);
  check('Latest diagnostic can be reviewed from settings',await ev(`$('issueText').textContent.includes('cleanup')`));
  await click('#issueClose');
  await nav('history');
  await until(`$('growthList').querySelector('[data-growth]')?.innerText.includes('Cursor')`);
  check('Growth uses the observed tool and threshold',await ev(`$('growthList').innerText.includes('12.0 MiB') && $('growthAlert').hidden`));
  await click('#growthLimit');
  check('Threshold shortcut opens the setting',await ev(`state.view==='settings' && document.activeElement.id==='setGrowth'`));
  await ev(`$('setGrowth').value='0.5';$('setGrowth').dispatchEvent(new Event('change'))`);
  await until(`$('growthLimit').textContent.includes('512 MiB')`);
  check('Growth setting is saved',await ev(`dw.getSettings().then(s=>s.notifyGrowthGB===0.5 && s.watchAI)`));
  await nav('history');
  await click('#growthList [data-growth]');
  check('Growth isolates the source without selecting it',await ev(`state.view==='ai' && !$('aiSource').hidden && !$('aiRows').innerText.includes('Windsurf') && $('aiClean').disabled`));
  await click('#aiSource button');
  await nav('overview');
  await click('#openTips');
  await fit('AI suggestions');
  check('Suggestions include only verified older caches',await ev(`$('aiRows').querySelectorAll('[data-suggestion]').length===1 && $('aiRows').innerText.includes('Cursor') && !$('aiRows').innerText.includes('Windsurf') && $('aiActions').hidden`));
  await capture('suggestions');
  await click('[data-suggestion]');
  await until(`!$('confirm').hidden`);
  check('Suggested cleanup requires confirmation for one cache',await ev(`$('confirm').innerText.includes('Cursor') && !$('confirm').innerText.includes('Windsurf')`));
  await click('#cNo');
  check('Cancelling a suggestion preserves data',fs.existsSync(path.join(fixture,'roaming/Cursor/GPUCache/data_0')));
  await click('[data-ai-tab="tools"]');
  await resize(1064,681);
  await nav('overview');
  const current=(await ev('dw.updateStatus()')).current;
  const example={current,latest:semver.inc(current,'patch'),newer:true,canInstall:true,phase:'available'};
  await ev(`paintUpdate(${JSON.stringify(example)})`);
  check('Traditional Chinese update & restart action',await ev(`$('updateNow').textContent==='更新並重新啟動'`));
  await capture('update-zh');
  await ev(`dw.updateStatus().then(paintUpdate)`);
  await nav('overview');
  check('Rendered trend and four sources',await ev(`!!$('trendSvg').querySelector('.spark') && $('sources').childElementCount===4`));
  check('Motion on bar and page',await ev(`document.getAnimations().some(a=>a.animationName==='grow-share')`));
  await click('#btnRescan');
  await until(`$('scanDialog').open && $('scanStages').childElementCount===5`);
  await capture('scan');
  await click('#hideScan');
  await until(`!state.busy && !$('scanDialog').open && $('scanStatus').hidden`,120000);
  check('Background scan reports actual completed stages',await ev(`$('stageCount').textContent==='5 / 5'`));
  await click('#legend [data-source="ai"]');
  check('Only two allowlisted tool caches have checkboxes',await ev(`document.querySelectorAll('#aiRows input').length===2`));
  await click('#aiFilter');
  check('Filter shows only eligible rows',await ev(`$('aiRows').childElementCount===2`));
  await click('#aiFilter');
  await click('#aiRows .item-info');
  check('Details slide in',await ev(`$('inspector').open && $('inspector').getAnimations().some(a=>a.animationName==='slide-in')`));
  await capture('drawer');
  await click('#drawerClose');
  await click('#aiUsage');
  check('Tool summary is read only',await ev("$('inspector').open && !!document.querySelector('.usage-table') && !$('drawerBody').querySelector('input')"));
  await click('#drawerClose');
  await click('[data-ai-tab="models"]');
  check('Model is inventory only',await ev(`!!$('aiRows').querySelector('.item-info') && !$('aiRows').querySelector('input') && $('aiActions').hidden`));
  await click('[data-ai-tab="duplicates"]');
  await click('[data-action="compare"]');
  await until(`!!$('aiRows').querySelector('[data-pair]')`);
  await click('[data-pair]');
  check('Byte-identical model copies verified',await ev(`$('drawerBody').querySelectorAll('.pair-path').length===2 && /[a-f0-9]{64}/.test($('drawerBody').textContent)`));
  await click('#drawerClose');
  await click('[data-ai-tab="projects"]');
  check('Projects read only',await ev(`$('aiRows').childElementCount===2 && !$('aiRows').querySelector('input')`));
  await click('#aiRows .item-info');
  await click('[data-action="ignore"]');
  await until(`$('scanStatus').hidden && $('aiRows').childElementCount===1`);
  await click('#aiFolders');
  await until(`$('inspector').open`);
  await click('[data-key="ignored"]');
  await until(`$('inspector').open && !$('drawerBody').querySelector('[data-key="ignored"]')`);
  await click('#drawerClose');
  await click('[data-ai-tab="tools"]');
  await click('#aiSelect');
  await click('#aiClean');
  await until("!$('confirm').hidden");
  await capture('confirm');
  await click('#cNo');
  check('Cancelled cleanup preserved cache',fs.existsSync(path.join(fixture,'roaming/Cursor/GPUCache/data_0')));
  const stale=await ev(`dw.aiClean('invalid',aiView.data().items.map(i=>i.id))`);
  check('Main refuses forged snapshot',stale.error==='stale');
  await click('#aiClean');
  await until("!$('confirm').hidden");
  await click('#cYes');
  await until(`!$('overlay').hidden && !$('pClose').hidden && $('scanStatus').hidden`);
  check('Manual cleanup removed both caches',!fs.existsSync(path.join(fixture,'roaming/Cursor/GPUCache/data_0')) &&
    !fs.existsSync(path.join(fixture,'roaming/Windsurf/Code Cache/js/index')));
  check('Unrecognized file and all protected data survived',['roaming/Cursor/GPUCache/keep.md','.codex/sessions/example.jsonl',
    'demo/temp_debug.py','.lmstudio/models/demo-a/example.gguf'].every(p=>fs.existsSync(path.join(fixture,p))));
  await capture('result');
  await click('#pClose');
  await nav('history');
  await until(`!!$('histList').querySelector('.cleanlog-row')`);
  await nav('analyze');
  await ev(`DWAnalyze.runScan(${JSON.stringify(fixture)})`);
  await until(`!!document.querySelector('.sun-seg')`);
  const session=path.join(fixture,'.codex','sessions','example.jsonl');
  const blocked=await ev(`dw.trashFiles([${JSON.stringify(session)}])`);
  check('General analysis refuses protected AI files',!blocked.results[0].ok && fs.existsSync(session));
  await click('#mapTree');
  check('Treemap draws measured rectangles',await ev(`document.querySelectorAll('rect.sun-seg').length>=3`));
  await capture('treemap');
  await click('#mapRing');
  check('Switch back to sunburst',await ev(`!!document.querySelector('path.sun-seg') && !$('sunCenter').hidden`));
  await nav('settings');
  await ev(`$('auditProfile').click()`);
  await until(`$('profileResults').open`);
  check('No legacy data is imported in the isolated test profile',await ev(`$('auditStatus').textContent===t('audit.empty')`));
  await ev(`$('profileResults').close()`);
  check('Preview has an isolated launch route',await ev(`!!$('openPreview') && dw.openPreview().then(status=>status==='blocked')`));
  await click('#setMotion');
  await until(`document.documentElement.dataset.motion==='reduce'`);
  await nav('overview');
  check('Reduced motion skips entrance effects',await ev(`!$('view-overview').getAnimations({subtree:true}).length`));
  check('Reduced motion draws the full trend',await ev(`getComputedStyle($('trendSvg').querySelector('.spark')).strokeDasharray==='none'`));
  await ev(`$('setLang').value='en';$('setLang').dispatchEvent(new Event('change'))`);
  await until(`state.lang==='en'`);
  await click('#themeFlip');
  await until(`document.documentElement.dataset.theme==='light'`);
  await capture('light');
  await fit('overview light English');
  await ev(`paintUpdate(${JSON.stringify(example)})`);
  check('One-click update prompt',await ev(`!$('updateBar').hidden && !$('updateNow').hidden && $('updateNow').textContent==='Update & restart'`));
  await capture('update');
  await click('#updateNow');
  await until(`$('updateBar').hidden`);
  check('A renderer announcement cannot install an unverified version',await ev(`(async()=>!(await dw.updateStatus()).newer)()`));
  await ev(`paintUpdate(${JSON.stringify({...example,phase:'downloading',percent:60})})`);
  check('Progress is visible with repeat installs disabled',await ev(`!$('updateProgress').hidden && $('updateProgress').value===60 && $('updateNow').hidden`));
  await ev(`dw.updateStatus().then(paintUpdate)`);
  await nav('ai');
  await capture('light-ai');
  check('English AI UI translated',await ev(`!/[一-龿]/.test($('view-ai').innerText)`));
  await click('[data-ai-tab="suggestions"]');
  check('After cleanup English suggestions are empty',await ev(`$('aiRows').innerText.includes('No caches meet') && !$('aiRows').querySelector('[data-suggestion]')`));
  await send('Emulation.clearDeviceMetricsOverride');
  check('No runtime errors',logs.length===0,logs.join(' '));
} finally { ws.close(); }
if(problems.length) throw Error(problems.join(', '));
console.log('Desktop OK');
