'use strict';
const developerView=(()=>{
  let status='',updates=[],pending=false;
  const label=k=>t('devtools.'+k);
  const retention=()=>state.settings?.dockerRetention || 'all';
  function render(){
    $('dockerTools').hidden=state.view!=='docker';
    $('developerTools').hidden=state.view!=='dev';
    $('retention').value=retention();
    $('checkSoftware').disabled=pending;
    $('softwareStatus').textContent=status?t('devtools.'+status,{n:updates.length}):'';
    $('softwareList').innerHTML=updates.map(u=>`<div class="software-row">
      <div><b>${esc(u.name)}</b><small>${esc(u.id)}</small></div>
      <span>${esc(u.current)} → <b>${esc(u.available)}</b></span>
      <button class="btn ghost small" data-install="${esc(u.id)}" ${pending?'disabled':''}>${esc(label('install'))}</button>
    </div>`).join('');
  }
  async function update(id){
    if (pending) return;
    pending=true; status=id?'installing':'busy';
    if(!id) updates=[];
    render();
    try {
      const result=await window.dw.softwareUpdates(id);
      if (result.status==='cancel') status='ready';
      else { status=result.status; updates=result.items||[]; }
    } catch {status='failed';updates=[];}
    finally {pending=false;render();}
  }
  function wire(){
    $('retention').onchange=async e=>{
      const select=e.target;
      select.disabled=true;
      try { state.settings=await window.dw.setSettings({dockerRetention:select.value}); }
      catch { showBanner(label('save')); }
      finally {select.disabled=false;render();}
    };
    $('checkSoftware').onclick=()=>update();
    $('softwareList').onclick=e=>{
      const b=e.target.closest('[data-install]');
      if (b) update(b.dataset.install);
    };
    $('manageProjects').onclick=async()=>{
      if ($('btnPickFolder').disabled) return;
      const root=await window.dw.pickFolder();
      if (!root) return;
      selectView('analyze');
      await DWAnalyze.runScan(root);
      DWAnalyze.switchTab('projects');
    };
  }
  return {wire,render,policyText:()=>label('retention')+' · '+label(retention())+' — '+label('estimate')};
})();
