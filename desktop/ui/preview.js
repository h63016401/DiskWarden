'use strict';
const {invoke,Channel}=window.__TAURI__?.core||{invoke:window.benchInvoke,Channel:class {}};
const launch=document.getElementById('launch');
let initialState=launch.content.textContent.startsWith('{')?JSON.parse(launch.content.textContent):invoke('initial');
launch.remove();
const $=id=>document.getElementById(id);
const desktop={glyph:name=>`<img class="preview-icon" width="19" height="19" alt="" src="assets/ui/${name}.svg">`,paintTrend(){}};
const labels={
  intro:['找出佔用空間的資料夾','See where your space goes'],
  introCopy:['選擇資料夾或本機磁碟，查看用量、重複檔和專案產物。快照僅保留在這次工作階段，預覽版不會清理檔案。','Choose a local drive or folder to explore usage, duplicate files and build outputs. Snapshots last for this session. This preview cannot remove files.'],
  readonly:['唯讀分析','Read-only analysis'],minimize:['縮到系統匣','Send to tray'],
  engine:['Rust 引擎 · 本機分析','Rust engine · Local analysis'],theme:['淺色模式','Light mode'],
  dark:['深色模式','Dark mode'],motion:['減少動態效果','Reduce motion'],animate:['開啟動畫','Enable motion'],
  denied:['無法讀取這個位置，請重新選擇本機資料夾。','Select a readable local folder.'],
  failed:['操作未完成，請重新選擇資料夾。','Operation interrupted. Choose the folder again.'],
  cancelHash:['取消比對','Cancel comparison'],
  appList:['應用程式','Apps'], cacheList:['快取用量','Caches'],
  appsHeading:['已安裝的應用程式','Installed applications'],
  cacheHeading:['快取空間用量','Cache usage'],
  appsHint:['顯示 Windows 登錄的估計容量。要解除安裝或檢查殘留，請回到 Beta 主程式。','Sizes are estimates from Windows. Use the beta app to uninstall or inspect leftovers.'],
  cacheHint:['顯示目前使用者的快取容量。實際可清理量需在 Beta 主程式重新掃描及確認。','These are current-user cache sizes. Review the eligible files in the beta app before cleaning.'],
  nameOrPublisher:['搜尋名稱或發行者','Search name or publisher'],filterCache:['搜尋快取名稱','Search caches'],
  refreshList:['重新整理','Refresh'],all:['全部','All'],scope:['篩選範圍','Filter results'],
  loading:['正在讀取本機資料…','Reading local inventory…'],
  empty:['沒有符合的項目。','No matching items.'],unknown:['未提供','Not reported'],
  listed:['項目','items'],measured:['已完整量測','Fully measured'],partial:['部分量測','Partial']
};
let lang=localStorage.lang||(/^zh/i.test(navigator.language)?'zh-TW':'en');
let theme=localStorage.theme||'dark', reduced=localStorage.motion==='reduce';
const local=key=>labels[key][lang==='zh-TW'?0:1];
function t(key,vars={}){
  let s=translations[lang]?.[key]||translations.en[key]||key;
  for(const [k,v] of Object.entries(vars))s=s.replaceAll('{'+k+'}',String(v));
  return s;
}
function bytes(n){
  const u=['B','KiB','MiB','GiB','TiB'];
  let v=Math.abs(Number(n)||0),i=0;
  while(v>=1024&&i<4){v/=1024;i++;}
  return v.toFixed(v>=100||!i?0:v>=10?1:2)+' '+u[i];
}
function showBanner(text){
  $('banner').textContent=text;
  $('banner').hidden=false;
}
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
window.DW={esc,bytes,t,lang:()=>lang,showBanner,confirmDialog:async()=>false};
const recent=[],historyByRoot=new Map();
let active=[],revision=0,onProgress,onDuplicate,restored;
function channel(cb){
  const c=new Channel();
  c.onmessage=cb;
  return c;
}
function compare(from,to,allocated){
  const a=active.find(s=>s.id===from),b=active.find(s=>s.id===to);
  if(!a||!b||!a.volume||a===b||a.root.path!==b.root.path||a.volume!==b.volume)return null;
  const copy=n=>({...n,size:allocated?n.allocated:n.size,children:n.children.map(copy)});
  return {...diffTrees(copy(a.root),copy(b.root),{limit:200}),prevAt:a.at,endAt:b.at};
}
const snapshots=()=>active.map(({id,name,at,root})=>({id,name,at,partial:root.partial}));
function respond(data,restore=false){
  revision=data.revision;
  const root=data.root.path;
  const index=recent.indexOf(root);
  if(index>=0)recent.splice(index,1);
  recent.unshift(root);
  if(recent.length>6)historyByRoot.delete(recent.pop());
  active=historyByRoot.get(root)||[];
  if(active.length && active.at(-1).volume!==data.volume)active=[];
  const save=(n,d)=>({...n,children:d?n.children.map(c=>save(c,d-1)):[],more:false});
  if(!restore||active.at(-1)?.id!==String(revision))active.push({id:String(revision),name:'',at:Date.now(),volume:data.volume,root:save(data.root,2)});
  if(active.length>12)active.shift();
  historyByRoot.set(root,active);
  const from=active.at(-2)?.id,to=active.at(-1).id;
  for(const item of [...data.largest,...data.projects])item.protected=true;
  data.extensions=data.types.map(([ext,size,count])=>({ext,size,count,kind:EXT_TO_KIND.get(ext)||'other'}));
  $('activity').textContent=(data.stats.files<1000?String(data.stats.files):data.stats.files.toLocaleString(lang))+' · '+bytes(data.stats.bytes)+' · '+data.stats.ms+' ms';
  return {...data,from,to,snapshots:snapshots(),diff:compare(from,to,false),recentRoots:[...recent]};
}
window.dw=Object.freeze({
  readOnly:true,
  pickFolder:()=>invoke('choose').catch(()=>{showBanner(local('denied'));return null;}),
  analyzeDrives:()=>invoke('drives'),
  analyzeStart:async root=>{
    $('banner').hidden=true;
    try{
      const restore=!!restored;
      const data=restored||await invoke('start',{root,progress:channel(e=>onProgress?.(e))});
      restored=null;
      return data.ok?respond(data,restore):data;
    }catch{return {ok:false,errorText:local('denied')};}
  },
  analyzeRecall:async root=>{
    active=historyByRoot.get(root)||[];
    const last=active.at(-1);
    if(!last)return {ok:false};
    const from=active.at(-2)?.id,to=last.id;
    return {ok:true,saved:true,root:structuredClone(last.root),from,to,snapshots:snapshots(),
      stats:{bytes:last.root.size,files:last.root.files,dirs:0,ms:0},recentRoots:[...recent],diff:compare(from,to,false)};
  },
  analyzeCompare:async(a,b,physical)=>compare(a,b,physical),
  analyzeRename:async(id,name)=>{
    const row=active.find(r=>r.id===id);
    if(!row)return null;
    row.name=name.trim().slice(0,48);return snapshots();
  },
  analyzeSubtree:target=>invoke('tree',{revision,target}).catch(()=>({ok:false})),
  analyzePause:paused=>invoke('control',{action:paused?'pause':'resume'}),
  analyzeCancel:()=>invoke('control',{action:'cancel'}),
  onAnalyzeProgress:cb=>{onProgress=cb;},
  onDupProgress:cb=>{onDuplicate=cb;},
  findDuplicates:async()=>{
    $('cancelHash').hidden=false;
    $('btnPickFolder').disabled=$('btnScanDrive').disabled=$('scanBranch').disabled=true;
    try{return await invoke('duplicates',{revision,progress:channel(e=>onDuplicate?.(e))});}
    catch{return {ok:false};}
    finally{
      $('cancelHash').hidden=true;
      $('btnPickFolder').disabled=$('btnScanDrive').disabled=$('scanBranch').disabled=false;
    }
  },
  copyText:text=>navigator.clipboard.writeText(text).catch(()=>showBanner(local('failed'))),
  revealPath:target=>invoke('reveal',{target}).catch(()=>showBanner(local('denied'))),
  getSettings:async()=>({recentRoots:recent})
});
function paint(){
  const doc=document.documentElement;
  doc.lang=lang;doc.dataset.theme=theme;doc.dataset.motion=reduced?'reduce':'auto';
  document.querySelectorAll('[data-i18n]').forEach(el=>el.textContent=t(el.dataset.i18n));
  document.querySelectorAll('[data-i18n-title]').forEach(el=>{
    el.title=t(el.dataset.i18nTitle);el.setAttribute('aria-label',el.title);
  });
  for(const id of ['intro','introCopy','readonly','engine','minimize','cancelHash','appList','cacheList','refreshList'])$(id).textContent=local(id);
  $('language').textContent=lang==='en'?'繁體中文':'English';
  $('theme').textContent=local(theme==='dark'?'theme':'dark');
  $('motion').textContent=local(reduced?'animate':'motion');
  DWAnalyze.repaint();
}
window.addEventListener('unhandledrejection',()=>showBanner(local('failed')));
$('language').onclick=()=>{localStorage.lang=lang=lang==='en'?'zh-TW':'en';paint();};
$('theme').onclick=()=>{localStorage.theme=theme=theme==='dark'?'light':'dark';paint();};
$('motion').onclick=()=>{reduced=!reduced;localStorage.motion=reduced?'reduce':'auto';paint();};
$('minimize').onclick=()=>invoke('to_tray',{ui:JSON.stringify({recent,entries:[...historyByRoot]})});
$('browse').onclick=()=>$('btnPickFolder').click();
$('volumes').onclick=()=>$('btnScanDrive').click();
const stop=document.createElement('button');
stop.hidden=true;stop.id='cancelHash';stop.className='btn ghost small';
stop.onclick=()=>dw.analyzeCancel();
$('btnFindDupes').after(stop);
const listState={kind:'',rows:[],pending:false};
function renderInventory(rows){
  const apps=listState.kind==='apps';
  const filter=$('filterList').value.trim().toLowerCase(),scope=$('filterScope').value;
  const visible=rows.filter(row=>{
    const label=apps?[row.name,row.publisher].join(' '):t('item.'+row.id);
    return label.toLowerCase().includes(filter) && (scope==='all' ||
      (apps?(scope==='running'?row.running:scope==='user'?row.scope==='user':row.scope!=='user'):
      scope==='measured'?!row.partial:row.partial));
  });
  const total=visible.reduce((n,r)=>n+(apps?r.size:r.bytes),0);
  $('listCount').textContent=visible.length?visible.length+' '+local('listed')+' · '+bytes(total):local('empty');
  const wrap=$('inventoryRows');
  wrap.innerHTML=visible.map(r=>{
    const title=apps?r.name:t('item.'+r.id);
    const detail=apps?[r.publisher,r.version,t(r.scope==='user'?'apps.user':'apps.machine')].filter(Boolean).join(' · '):
      lang==='en'&&r.files===1?'1 file':t('an.filesN',{n:r.files.toLocaleString(lang)});
    const mark=apps?(r.running?t('apps.inUse'):''):(r.partial?local('partial'):'');
    return `<div class="inv-item">${desktop.glyph(apps?'package':'folder')}<span><b>${esc(title)}</b>
      <small>${esc(detail)}</small></span><em class="${apps?'live':'partial'}">${esc(mark)}</em>
      <strong class="mono">${apps?(r.size?bytes(r.size):local('unknown')):(r.partial?'≥ ':'')+bytes(r.bytes)}</strong></div>`;
  }).join('');
  wrap.scrollTop=0;
}
async function loadInventory(){
  if(listState.pending)return;
  listState.pending=true;
  const kind=listState.kind;
  $('refreshList').disabled=true;
  $('cacheList').disabled=$('appList').disabled=true;
  $('listCount').textContent=local('loading');
  $('inventoryRows').replaceChildren();
  try{
    const rows=await invoke('inventory',{kind});
    if(!$('inventory').open)return;
    if(!Array.isArray(rows))throw Error('invalid inventory');
    listState.rows=rows;
    renderInventory(rows);
  }catch{
    listState.rows=[];$('listCount').textContent=local('failed');
  }finally{
    listState.pending=false;
    $('refreshList').disabled=false;
    $('cacheList').disabled=$('appList').disabled=false;
    if(!$('inventory').open){listState.rows=[];$('inventoryRows').replaceChildren();}
  }
}
function openInventory(kind){
  const apps=kind==='apps';
  listState.kind=kind;
  $('listHeading').textContent=local(apps?'appsHeading':'cacheHeading');
  $('listHint').textContent=local(apps?'appsHint':'cacheHint');
  const input=$('filterList');
  input.value='';input.placeholder=local(apps?'nameOrPublisher':'filterCache');
  input.setAttribute('aria-label',input.placeholder);
  const modes=apps?[['all',local('all')],['running',t('apps.inUse')],['user',t('apps.user')],['machine',t('apps.machine')]]:
    ['all','measured','partial'].map(key=>[key,local(key)]);
  $('filterScope').setAttribute('aria-label',local('scope'));
  $('filterScope').replaceChildren(...modes.map(([id,text])=>new Option(text,id)));
  $('inventory').showModal();
  input.focus();
  loadInventory();
}
$('inventory').onclose=()=>{listState.rows=[];$('inventoryRows').replaceChildren();};
$('cacheList').onclick=()=>openInventory('cache');
$('appList').onclick=()=>openInventory('apps');
$('refreshList').onclick=loadInventory;
$('dismissList').onclick=()=>$('inventory').close();
$('filterList').oninput=$('filterScope').onchange=()=>{if(!listState.pending)renderInventory(listState.rows);};
DWAnalyze.wire();
paint();
(async()=>{
  const startup=await initialState;
  initialState=null;
  const shown=invoke('ready');
  performance.mark('dw-shell-ready');
  if(startup.failed)showBanner(local('denied'));
  document.body.dataset.ready='true';
  if(startup.ui){
    const stored=JSON.parse(startup.ui);
    recent.push(...stored.recent);
    for(const [key,rows] of stored.entries)historyByRoot.set(key,rows);
  }
  restored=startup.last;
  const root=startup.path||restored?.root?.path;
  if(root)await DWAnalyze.runScan(root);
  performance.mark('dw-first-view');
  await shown;
})();
