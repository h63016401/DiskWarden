'use strict';
// Only keep the last structured event for this session. Never collect a log,
// exception, screenshot or stack. The main process allowlists all fields.
const issues=(()=>{
  let recent,preview;
  function remember(data){recent=data;}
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
    remember(data);
    const action=document.createElement('button');
    action.className='link';
    action.textContent=t('issue.report');
    action.onclick=()=>open(data);
    el.append(' · ',action);
  }
  function result(data,ids){
    remember(data);
    $('pReport').hidden=false;
    $('pReport').onclick=()=>open(data);
    $('pRetry').hidden=!ids.length;
    $('pRetry').onclick=async()=>{
      if(state.busy) return;
      $('overlay').hidden=true;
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
  return {wire,attach,result};
})();
