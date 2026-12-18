// Verify the installed app in the disposable Windows runner. An invisible
// window can render correctly even when MainWindowHandle is zero.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import WebSocket from 'ws';

const port=Number(process.env.DW_CDP_PORT);
assert.ok(Number.isInteger(port) && port>1024 && port<65536);
const root=process.argv.includes('--built')?path.resolve('dist/win-unpacked'):process.argv[2];
assert.ok(path.isAbsolute(root));
const entry=path.join(root,'resources','app.asar','src','renderer','index.html');
const {version}=JSON.parse(readFileSync('package.json','utf8'));
const host='127.0.0.1:'+port;
const deadline=Date.now()+75000;
let page, problem='no renderer';
while(Date.now()<deadline){
  try {
    const list=await (await fetch('http://'+host+'/json/list',{signal:AbortSignal.timeout(2500),redirect:'error'})).json();
    page=list.find(p=>p.type==='page' && p.url.startsWith('file:///') &&
      fileURLToPath(p.url).toLowerCase()===entry.toLowerCase());
    if(page) break;
    problem='page not loaded from installed app.asar';
  }catch{ problem='waiting for installed app debugger'; }
  await wait(400);
}
assert.ok(page,problem);
const endpoint=new URL(page.webSocketDebuggerUrl);
assert.equal(endpoint.protocol,'ws:');
assert.equal(endpoint.host,host);
const ws=new WebSocket(endpoint,{handshakeTimeout:5000});
try{
  await once(ws,'open');
  let id=0;
  async function evaluate(expression){
    const reply=once(ws,'message',{signal:AbortSignal.timeout(10000)});
    ws.send(JSON.stringify({id:++id,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}));
    const [raw]=await reply;
    const res=JSON.parse(raw);
    assert.equal(res.id,id);
    assert.ok(!res.error && !res.result.exceptionDetails,'renderer did not respond successfully');
    return res.result.result.value;
  }
  let ready=false;
  while(Date.now()<deadline){
    ready=await evaluate(`document.readyState==='complete' && document.title==='DiskWarden' &&
      !!window.DW && !!window.dw && !!document.querySelector('#view-overview.on') &&
      !!document.querySelector('.nav-i[data-view="overview"][aria-current="page"]') &&
      document.querySelector('#setLang')?.options.length>=3`);
    if(ready) break;
    await wait(350);
  }
  assert.ok(ready,'main screen did not finish loading');
  const state=await evaluate(`(async()=>{
    document.querySelector('.nav-i[data-view="settings"]').click();
    const settings=document.querySelector('#view-settings.on #setLang').getBoundingClientRect().width>0;
    const info=await window.dw.getSettings();
    const status=await window.dw.updateStatus();
    document.querySelector('.nav-i[data-view="overview"]').click();
    return {settings,overview:!!document.querySelector('#view-overview.on'),
      locale:info.resolvedLang,renderedLocale:document.documentElement.lang,
      translated:document.querySelector('.nav-i[data-view="settings"] span').textContent===window.DW.t('nav.settings'),
      version:status.current};
  })()`);
  assert.ok(['en','zh-TW'].includes(state.locale));
  assert.deepEqual(state,{settings:true,overview:true,locale:state.locale,renderedLocale:state.locale,translated:true,version});
  if(process.env.DW_VERIFY_BETA_UPGRADE==='1'){
    const retained=await evaluate(`window.dw.getSettings().then(s=>[s.resolvedLang,s.resolvedTheme,s.notifyGrowthGB,s.autoLaunch])`);
    assert.deepEqual(retained,['zh-TW','light',7.5,false]);
    console.log('Verified retained language, theme, threshold and startup preference');
  }
  console.log('Verified installed version, renderer, settings IPC and overview navigation',version);
} finally { ws.terminate(); }
