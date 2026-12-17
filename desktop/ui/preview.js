'use strict';
const {invoke,Channel}=window.__TAURI__?.core||{invoke:window.benchInvoke,Channel:class {}};
const $=id=>document.getElementById(id);
const desktop={glyph:name=>`<i class="glyph" style="--icon:url('assets/ui/${name}.svg')" aria-hidden="true"></i>`,paintTrend(){}};
const labels={
  intro:['找出佔用空間的資料夾','See where your space goes'],
  introCopy:['選擇資料夾或本機磁碟，查看用量、重複檔和專案產物。快照僅保留在這次工作階段，預覽版不會清理檔案。','Choose a local drive or folder to explore usage, duplicate files and build outputs. Snapshots last for this session. This preview cannot remove files.'],
  readonly:['唯讀分析','Read-only analysis'],minimize:['縮到系統匣','Send to tray'],
  engine:['Rust 引擎 · 本機分析','Rust engine · Local analysis'],theme:['淺色模式','Light mode'],
  dark:['深色模式','Dark mode'],motion:['減少動態效果','Reduce motion'],animate:['開啟動畫','Enable motion'],
  denied:['無法讀取這個位置，請重新選擇本機資料夾。','Select a readable local folder.'],
  failed:['操作未完成，請重新選擇資料夾。','Operation interrupted. Choose the folder again.'],
  cancelHash:['取消比對','Cancel comparison']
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
  $('activity').textContent=data.stats.files.toLocaleString()+' · '+bytes(data.stats.bytes)+' · '+data.stats.ms+' ms';
  return {...data,from,to,snapshots:snapshots(),diff:compare(from,to,false),recentRoots:[...recent]};
}
window.dw=Object.freeze({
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
  for(const id of ['intro','introCopy','readonly','engine','minimize','cancelHash'])$(id).textContent=local(id);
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
DWAnalyze.wire();
paint();
(async()=>{
  const [startup]=await Promise.all([invoke('initial'),invoke('ready')]);
  document.body.dataset.ready='true';
  if(startup.ui){
    const stored=JSON.parse(startup.ui);
    recent.push(...stored.recent);
    for(const [key,rows] of stored.entries)historyByRoot.set(key,rows);
  }
  restored=startup.last;
  const root=startup.path||restored?.root?.path;
  if(root)await DWAnalyze.runScan(root);
})();
