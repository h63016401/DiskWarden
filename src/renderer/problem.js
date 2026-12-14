'use strict';
// Only keep the last structured event for this session. Never collect a log,
// exception, screenshot or stack. The main process allowlists all fields.
const issues=(()=>{
  let recent,preview;
  const events=[];
  function mark(event,reason,code){
    events.push({event,reason,code,at:performance.now()});
    if(events.length>8) events.shift();
  }
  function category(error){
    const code=error?.code||String(error?.message||'').match(/\b(E[A-Z]+)\b/)?.[1];
    return new Map([['EACCES','access'],['EPERM','access'],['EBUSY','busy'],['ENOENT','missing'],
      ['ENOSPC','space'],['ETIMEDOUT','timeout'],['EIO','io']]).get(code)||'other';
  }
  function remember(data){
    const {operation,reason,code}=data;
    const partial=operation==='cleanup' && data.failed===0 &&
      (data.changed>0 || data.locked>0 || data.skippedItems>0);
    const event=partial?'cleanup.partial':operation==='measure' && reason==='limit'?'measure.limit':operation+'.failed';
    mark(event,reason,code);
    const now=performance.now();
    recent={...data,events:events.map(({at,...e})=>({...e,age:Math.round((now-at)/1000)}))};
    return recent;
  }
  async function open(data=recent){
    const info=data||{operation:'general',reason:'manual'};
    const text=await window.dw.diagnostic('preview',info).catch(()=>null);
    if(!text){showBanner(t('issue.fail'));return;}
    preview=info;
    $('issueType').textContent=t(data?'issue.last':'issue.manual');
    $('issueText').textContent=text;
    $('issueStatus').textContent='';
    $('issueDialog').showModal();
  }
  function attach(el,data){
    const report=remember(data);
    const action=document.createElement('button');
    action.className='link';
    action.textContent=t('issue.report');
    action.onclick=()=>open(report);
    el.append(' · ',action);
  }
  function result(data,ids){
    const report=remember(data);
    $('pReport').hidden=false;
    $('pReport').onclick=()=>open(report);
    $('pRetry').hidden=!ids.length;
    $('pRetry').onclick=async()=>{
      if(state.busy) return;
      $('overlay').hidden=true;
      mark('retry');
      state.selected.clear();
      renderList();
      if(!await doScan()) return;
      const eligible=visibleItems().filter(i=>!i.partial && ids.includes(i.id));
      if(!eligible.length) return showBanner(t('repair.again'),'warn');
      state.selected=new Set(eligible.map(i=>i.id));
      renderList();
      // Always return to the confirmation dialog before a second attempt.
      await startClean();
    };
  }
  function wire(){
    $('issueClose').onclick=()=>$('issueDialog').close();
    $('reportProblem').onclick=()=>open();
    $('issueCopy').onclick=async()=>{
      try{
        await window.dw.copyText($('issueText').textContent);
        $('issueStatus').textContent=t('issue.copied');
      }catch{$('issueStatus').textContent=t('issue.fail');}
    };
    $('issueOpen').onclick=async()=>{
      const ok=await window.dw.diagnostic('open',preview).catch(()=>false);
      if(ok) $('issueDialog').close();
      else $('issueStatus').textContent=t('issue.fail');
    };
    const unexpected=()=>remember({operation:'general',reason:'unexpected'});
    window.addEventListener('error',unexpected);
    window.addEventListener('unhandledrejection',unexpected);
  }
  return {wire,attach,result,mark,category,remember};
})();
