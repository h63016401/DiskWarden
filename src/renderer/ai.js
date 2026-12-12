'use strict';
const aiView = (() => {
  let data, comparison, tab='tools', job='', safeOnly=false, notice='', limit=100;
  const selected=new Set();
  const items=()=>data?.items||[];
  const eligible=i=>i.group==='tools' && i.risk==='safe' && i.reclaimable>0;
  const chosen=()=>items().filter(i=>eligible(i)&&selected.has(i.id));
  const leaf=p=>p.split(/[\\/]/).pop();
  const groups=()=>comparison?.groups || data?.duplicates || [];
  const date=i=>i.modified?new Date(i.modified).toLocaleDateString(state.lang):'—';
  const risk=i=>`<span class="badge ${i.risk}">${esc(t((['safe','review'].includes(i.risk)?'risk.':'ai.')+i.risk))}</span>`;
  const source=i=>`<span class="source-label"><i class="tile">${desktop.glyph(i.group==='tools'?'code-xml':i.group==='models'?'box':'folder')}</i>
    <span>${esc(i.tool)}<small>${esc(leaf(i.path))}${i.git?' · '+esc(t('ai.git.'+i.git)):''}</small></span></span>`;
  const detail=(label,value)=>`<h3>${esc(t(label))}</h3><p>${esc(value)}</p>`;
  const button=(action,text,cls='ghost small')=>`<button class="btn ${cls}" data-action="${action}">${esc(t(text))}</button>`;

  function selection() {
    const list=chosen();
    $('aiSelected').textContent=list.length ? t('ai.selected',{n:list.length,size:bytes(desktop.sum(list,'reclaimable'))}):t('ai.manual');
    $('aiActions').classList.toggle('active',!!list.length);
    $('aiClean').disabled=!list.length || !!job;
    $('aiClear').hidden=!list.length;
    for(const box of $('aiRows').querySelectorAll('input')) {
      box.checked=selected.has(box.value);
      box.closest('.ai-grid').classList.toggle('picked',box.checked);
    }
  }

  function render() {
    const {metric,sum}=desktop;
    const byGroup=items().filter(i=>i.group===tab);
    const list=byGroup.filter(i=>!safeOnly || eligible(i));
    const dup=tab==='duplicates';
    const tools=tab==='tools';
    $('btnRescan').disabled=!!job || state.busy;
    const metricSize=(k,n)=>metric(k,data?bytes(n):'—');
    $('aiStats').innerHTML=metricSize('ai.total',sum(items(),'size'))+metricSize('summary.estimate',sum(items(),'reclaimable'))+
      metricSize('ai.models',sum(items().filter(i=>i.group==='models'),'size'))+
      metricSize('ai.projects',sum(items().filter(i=>i.group==='projects'),'size'));
    for (const b of $('aiTabs').children) {
      b.classList.toggle('active',b.dataset.aiTab===tab);
      b.setAttribute('aria-pressed',String(b.dataset.aiTab===tab));
    }
    $('aiGroup').textContent=t('ai.'+tab)+' · '+(dup?groups():list).length;
    $('aiSelect').hidden=!tools || !list.some(eligible);
    $('aiSelect').disabled=!!job;
    $('aiHead').hidden=dup;
    $('aiFilter').hidden=!tools;
    $('aiFilter').textContent=t(safeOnly?'ai.show':'ai.filter');
    $('aiFilter').setAttribute('aria-pressed',String(safeOnly));
    $('aiRescan').disabled=!!job;
    $('aiFolders').disabled=$('setFolders').disabled=!!job;
    const msgs=[];
    if (notice) msgs.push(t('ai.'+notice));
    if (data?.truncated) msgs.push(t('ai.limited'));
    if (data?.errors.length) msgs.push(t('ai.partial'));
    if (comparison?.skipped) msgs.push(t('ai.skipped',{n:comparison.skipped}));
    $('aiIssues').hidden=!msgs.length;
    $('aiIssues').textContent=msgs.join(' ');
    if (data?.errors.length) $('aiIssues').insertAdjacentHTML('beforeend',button('issues','ai.details'));
    let html='';
    if (dup) {
      html=`<div class="compare"><span>${esc(t('ai.compareHint'))} ${esc(t('ai.duplicateHint'))}</span>
        <button class="btn small" data-action="compare" ${!data?.candidates||job?'disabled':''}>${esc(t('ai.hash',{n:data?.candidates||0}))}</button></div>`;
      html+=groups().slice(0,limit).map((g,k)=>`<button class="duplicate-row" data-pair="${k}">
        ${desktop.glyph('files')}<span>${esc(t('ai.'+g.kind))} · ${esc(leaf(g.paths[0]))}</span>
        <b>${bytes(g.size)} × ${g.paths.length}</b>${desktop.glyph('chevron-right')}</button>`).join('');
      if (!groups().length && (comparison || !data?.candidates)) html+=`<p class="empty">${esc(t('ai.none'))}</p>`;
    } else {
      html=list.slice(0,limit).map(i=>`<div class="ai-grid">
        ${eligible(i)?`<input type="checkbox" value="${i.id}" aria-label="${esc(i.tool+' '+leaf(i.path))}" ${job?'disabled':''}>`:desktop.glyph('lock-keyhole')}
        <button class="item-info" data-item="${i.id}" title="${esc(i.path)}">${source(i)}</button>
        <b>${bytes(i.size)}</b><span>${date(i)}</span>${risk(i)}
        <button class="link" data-item="${i.id}">${esc(t('ai.details'))} ›</button>
      </div>`).join('');
      if (!list.length) html=`<div class="empty">${esc(t(job?'ai.scan':tab==='projects'?'ai.noProject':'ai.empty'))}</div>`;
    }
    if ((dup?groups():list).length>limit) html+=button('more','ai.more');
    $('aiRows').innerHTML=html;
    $('aiActions').hidden=!tools;
    selection();
  }

  function open(title,body,handler) {
    $('drawerTitle').textContent=title;
    $('drawerBody').innerHTML=body;
    $('drawerBody').onclick=e=>{
      const b=e.target.closest('button');
      if (b) handler?.(b);
    };
    $('inspector').showModal();
    $('inspector').scrollTop=0;
  }

  function inspect(i) {
    if (!i) return;
    const canClean=eligible(i);
    let models='';
    if (i.tags?.length) models+=detail('ai.tags',i.tags.join(' · '));
    if (i.downloads?.files) models+=detail('ai.downloads',t('an.filesN',{n:i.downloads.files})+' · '+bytes(i.downloads.size));
    if (i.weights?.length) {
      models+=`<h3>${esc(t('ai.weights'))}</h3>`+i.weights.map((file,n)=>
        `<button class="pair-path" data-weight="${n}">${desktop.glyph('folder-open')}
          ${esc(file.path.slice(i.path.length+1))} · ${bytes(file.size)} ${file.pending?esc(t('ai.pending')):''}</button>`).join('');
    }
    const body=`${source(i)}<div class="surface drawer-stat">${risk(i)}<strong>${bytes(i.size)}</strong>
      <p>${esc(t('summary.estimate'))} · ${bytes(i.reclaimable)}</p><p>${esc(t('ai.modified'))} · ${date(i)}</p></div>`+
      detail('ai.path',i.path)+detail('ai.reason',t('ai.reason.'+i.kind)+(i.git?' '+t('ai.git.'+i.git):''))+
      detail('ai.effect',canClean?t('ai.noAuto'):i.kind==='model'?t('ai.original',{tool:i.tool}):t('ai.readonly'))+models+
      `<div class="drawer-actions">${button('reveal','ai.open')}${i.group==='projects'?button('ignore','ai.ignore'):''}
      ${canClean?button('select',selected.has(i.id)?'ai.unselect':'ai.select',''):''}</div>`;
    open(t('ai.details'),body,b=>{
      if (b.hasAttribute('data-weight')) return window.dw.revealPath(i.weights[Number(b.dataset.weight)].path);
      if (b.dataset.action==='reveal') return window.dw.revealPath(i.path);
      $('inspector').close();
      if (b.dataset.action==='ignore') config('ignore','projects',i.id);
      if (b.dataset.action==='select' && !job && items().includes(i)) {
        if (selected.has(i.id)) selected.delete(i.id); else selected.add(i.id);
        selection();
      }
    });
  }

  function inspectPair(g) {
    open(t('ai.'+g.kind),detail('ai.effect',t('ai.duplicateHint'))+(g.hash?detail('ai.hashLabel',g.hash):'')+
      g.paths.map((p,i)=>`<button class="pair-path" data-file="${i}">${desktop.glyph('folder-open')}${esc(p)}</button>`).join(''),
      b=>window.dw.revealPath(g.paths[Number(b.dataset.file)]));
  }

  async function config(op,group,value) {
    const cfg=await window.dw.aiConfig(op,group,value);
    if (!cfg) return;
    if (cfg.error) {notice=cfg.error; render();return;}
    if (op) {
      data=comparison=null;
      selected.clear();
      $('inspector').close();
      desktop.render();
      await scan();
      if (op==='ignore') return;
    }
    let body=`<p>${esc(t('ai.scopeHint'))}</p>`;
    for (const key of ['projects','models','exclude','ignored']) {
      body+=`<h3>${esc(t('ai.'+key))}</h3>`;
      body+=cfg[key].map((p,i)=>`<div class="config-row"><span>${esc(p.path||p)}</span>
        <button class="link" data-remove="${i}" data-key="${key}">${esc(t(key==='ignored'?'ai.restore':'ai.remove'))}</button></div>`).join('');
      if (key!=='ignored') body+=`<button class="btn ghost small" data-key="${key}">+ ${esc(t('ai.add'))}</button>`;
    }
    open(t('ai.scope'),body,b=>config(b.hasAttribute('data-remove')?'remove':'pick',b.dataset.key,Number(b.dataset.remove)));
  }

  async function scan(compare=false) {
    if (job || compare && !data) return false;
    job=compare?'compare':'scan';
    notice='';
    $('scanStatus').hidden=false;
    $('scanMessage').textContent=t('ai.scan');
    render();
    try {
      const res=await (compare ? window.dw.aiCompare(data.batch) : window.dw.aiScan());
      if (res.error || res.cancelled) notice=res.error || 'cancelled';
      else if (compare) comparison=res;
      else {
        data=res;
        comparison=null;
        selected.clear();
        limit=100;
        desktop.render();
      }
    } catch {notice='failed';}
    finally {
      job='';
      $('scanStatus').hidden=true;
      render();
    }
    return !notice;
  }

  async function clean() {
    const list=chosen();
    if (!list.length || job || !data) return;
    const snapshot=data;
    const bodyHtml=`<div class="drawer-stat surface">${esc(t('summary.estimate'))}<strong>${bytes(desktop.sum(list,'reclaimable'))}</strong></div>`+
      list.map(i=>`<div class="config-row">${source(i)}<b>${bytes(i.reclaimable)}</b></div>`).join('')+
      `<p>${esc(t('ai.noAuto'))}</p>`;
    if (!await confirmDialog({title:t('ai.confirm'),bodyHtml})) return;
    if (snapshot!==data || job) {notice='stale';render();return;}
    job='clean';
    showProgress(t('ai.checking'));
    $('cleanDial').hidden=false;
    desktop.dial('clean',0,list.length);
    try {
      const result=await window.dw.aiClean(snapshot.batch,list.map(i=>i.id));
      if (result.error) { $('pTitle').textContent=t('ai.'+result.error); return; }
      const skipped=desktop.sum(result.results,'skipped');
      $('pTitle').textContent=t(skipped?'ai.incomplete':'ai.complete');
      $('pResult').textContent=result.removed?bytes(result.bytes):t('ai.noChange');
      $('pResult').classList.toggle('partial',!!skipped);
      $('pResult').hidden=false;
      logLine(t('ai.removed',{n:result.removed,size:bytes(result.bytes)}));
      if (result.delta!==null) logLine(t('ai.delta',{size:desktop.signed(result.delta)}));
      if (skipped) logLine(t('ai.skipped',{n:skipped}));
      for (const r of result.results) if (r.busy) logLine(t('ai.idle',{tool:r.tool}));
    } catch { $('pTitle').textContent=t('ai.incomplete'); logLine(t('ai.warning')); }
    finally {
      $('cleanDial').hidden=true;
      setProgress(1);
      setLive('',null);
      $('pClose').hidden=false;
      $('pClose').focus();
      data=comparison=null;
      selected.clear();
      job='';
      loadCleanHistory();
      if(!state.busy) doScan();
      scan();
    }
  }

  function wire() {
    $('aiTabs').onclick=e=>{
      const b=e.target.closest('[data-ai-tab]');
      if (!b) return;
      tab=b.dataset.aiTab;
      selected.clear();
      limit=100;
      safeOnly=false;
      render();
    };
    $('aiFilter').onclick=()=>{safeOnly=!safeOnly; render();};
    $('aiSelect').onclick=()=>{items().filter(eligible).forEach(i=>selected.add(i.id));selection();};
    $('aiClear').onclick=()=>{selected.clear();selection();};
    $('aiRows').onchange=e=>{
      const box=e.target;
      if (box.checked) selected.add(box.value); else selected.delete(box.value);
      selection();
    };
    $('aiIssues').onclick=()=>{if (data?.errors.length) open(t('ai.partial'),data.errors.map(e=>detail('ai.path',e.path)).join(''));};
    $('aiRows').onclick=e=>{
      const b=e.target.closest('button');
      if (!b) return;
      if (b.dataset.item) inspect(items().find(i=>i.id===b.dataset.item));
      if (b.dataset.pair) inspectPair(groups()[Number(b.dataset.pair)]);
      if (b.dataset.action==='compare') scan(true);
      if (b.dataset.action==='more') { limit+=100; render(); }
    };
    $('drawerClose').onclick=()=>$('inspector').close();
    $('aiFolders').onclick=$('setFolders').onclick=()=>config();
    $('aiRescan').onclick=()=>scan();
    $('stopScan').onclick=()=>window.dw.aiCancel();
    $('aiClean').onclick=clean;
    window.dw.onAIProgress(p=>{
      if (job==='clean') {
        setLive(p.tool);
        setProgress((p.count-1)/p.total);
        desktop.dial('clean',p.count-1,p.total);
      }
      else if (!p.done) $('scanMessage').textContent=t(job==='compare'?'ai.comparing':'ai.running',{n:p.count,tool:p.tool});
    });
  }
  return {wire,render,scan,data:()=>data,running:()=>!!job};
})();
