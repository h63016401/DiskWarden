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
    <span>${esc(i.tool)}<small>${esc(leaf(i.path))}${i.versionCount?' · '+esc(t('ai.versions'))+' '+i.versionCount:''}${i.git?' · '+esc(t('ai.git.'+i.git)):''}</small></span></span>`;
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

  let filter='', filterAt=0, expiryTimer;
  function filterSource(name,at) {
    const match=items().find(i=>i.tool===name && i.group!=='projects');
    filter=name;
    filterAt=at;
    tab=match?.group || (['Ollama','Hugging Face','LM Studio','ComfyUI','Stable Diffusion'].includes(name)?'models':'tools');
    safeOnly=false;
    selected.clear();
    limit=100;
    render();
  }

  function renderSuggestions(tips) {
    if (!data || job) return `<p class="empty">${esc(t(job?'ai.scan':'ai.noScan'))}</p>`;
    if (Date.now()>=data.expires) return `<p class="empty">${esc(t('ai.stale'))}</p>`;
    const head=`<div class="tips-intro"><div><strong>${bytes(desktop.sum(tips,'bytes'))}</strong>
      <span>${esc(t('ai.tipTotal'))}</span></div><p>${esc(t('ai.tipRule'))}</p></div>`;
    const rows=tips.map(({item,days,bytes:size})=>
      `<div class="tip-row">
        <button class="item-info" data-item="${item.id}">${source(item)}</button>
        <div class="tip-reason"><strong>${esc(t('ai.tipAge',{n:days}))}</strong>
          <small>${esc(t('ai.tipEffect',{tool:item.tool}))}</small></div>
        <b>${bytes(size)}</b>
        <button class="btn ghost small" data-suggestion="${item.id}">${esc(t('ai.confirm'))}</button>
      </div>`).join('');
    return head+(rows || `<p class="empty">${esc(t('ai.noTips'))}</p>`);
  }

  function render() {
    const {metric,sum}=desktop;
    const eligibleById=new Map(items().filter(eligible).map(i=>[i.id,i]));
    const tips=(data?.suggestions||[]).map(tip=>({...tip,item:eligibleById.get(tip.id)})).filter(tip=>tip.item);
    const suggestions=tab==='suggestions';
    const count=data && Date.now()<data.expires ? tips.length : 0;
    const suffix=count?' · '+count:'';
    $('openTips').textContent=t('review.ai')+suffix;
    $('aiTabs').querySelector('[data-ai-tab="suggestions"]').textContent=t('ai.suggestions')+suffix;
    $('aiSource').hidden=!filter;
    $('aiSource').querySelector('span').textContent=filter && filterAt>(data?.observedAt||0)
      ? t('ai.newerSample',{tool:filter}) : filter;
    const byGroup=items().filter(i=>i.group===tab && (!filter || i.tool===filter));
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
    $('aiGroup').textContent=suggestions?t('ai.tipTitle'):t('ai.'+tab)+' · '+(dup?groups():list).length;
    $('aiSelect').hidden=!tools || !list.some(eligible);
    $('aiSelect').disabled=!!job;
    $('aiHead').hidden=dup || suggestions;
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
    if (suggestions) {
      html=renderSuggestions(tips);
    } else if (dup) {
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
      if (!list.length) html=`<div class="empty">${esc(t(job?'ai.scan':filter?'ai.filteredEmpty':tab==='projects'?'ai.noProject':'ai.empty'))}</div>`;
    }
    if ((dup?groups():list).length>limit) html+=button('more','ai.more');
    $('aiRows').innerHTML=html;
    $('aiActions').hidden=!tools;
    selection();
  }

  function open(title,body,handler) {
    $('drawerBody').onchange=null;
    $('inspector').classList.remove('usage-wide');
    $('drawerTitle').textContent=title;
    $('drawerBody').innerHTML=body;
    $('drawerBody').onclick=e=>{
      const b=e.target.closest('button');
      if (b) handler?.(b);
    };
    $('inspector').showModal();
    $('inspector').scrollTop=0;
  }

  function usage(){
    const keys=['trees','logs','models','history','other'];
    const rows=modelUsage.breakdown(items());
    open(t('model.usage'),`<div class="usage-table"><div><b>${esc(t('ai.name'))}</b>${keys.map(k=>`<span>${esc(t('model.'+k))}</span>`).join('')}<b>${esc(t('summary.measured'))}</b></div>`+
      rows.map(row=>`<div><b>${esc(row.name)}${row.partial?' *':''}</b>${keys.map(k=>`<span>${row[k]?bytes(row[k]):'—'}</span>`).join('')}<b>${bytes(row.total)}</b></div>`).join('')+
      '</div><p>'+esc(t('ai.readonly'))+(rows.some(r=>r.partial)?' * '+esc(t('review.partial')):'')+'</p>');
    $('inspector').classList.add('usage-wide');
  }

  function compareVersions(i){
    const choices=new Set();
    open(t('model.try')+' · '+i.tool,`<div class="usage-grid"><section>
      ${button('back','model.back')}
      <h3>${esc(t('ai.versions'))} · ${i.versions.length} / ${i.versionCount}</h3>
      ${i.versions.map((v,n)=>`<label><input type="checkbox" data-version="${n}"><span>${esc(v.name)}<small>${bytes(v.total)} · ${esc(t('ai.common'))} ${bytes(v.common)}</small></span></label>`).join('')}
      </section><aside><div id="modelTotals" aria-live="polite"></div><p>${esc(t('model.check'))}</p>
      <div id="modelRefs"></div></aside></div>`,b=>{
        if(b.dataset.action==='back'){
          inspect(i);
          $('drawerBody').querySelector('[data-action=simulate]')?.focus();
        }
      });
    $('inspector').classList.add('usage-wide');
    const update=()=>{
      const result=modelUsage.simulate(i,choices);
      $('modelTotals').innerHTML=['total','retained','free'].map((key,n)=>{
        const value=[result.total,result.retained,result.estimate][n];
        return `<div>${esc(t('model.'+key))}<strong>${value===null?esc(t('model.unsure')):bytes(value)}</strong></div>`;
      }).join('')+(result.estimate===null?`<p>${esc(t('model.explain'))}</p>`:'');
      $('modelRefs').innerHTML=result.shared.length?`<h3>${esc(t('model.shared'))}</h3>`+result.shared.map(g=>{
        const names=[...g.remaining,...g.extra];
        if(g.hidden>g.extra.length) names.push(t('model.more',{n:g.hidden-g.extra.length}));
        return `<details><summary>${esc(t('an.filesN',{n:g.files}))} · ${bytes(g.size)}</summary>
          <p>${g.samples.map(esc).join('<br>')}</p><b>${names.length?names.map(esc).join('<br>'):esc(t('model.none'))}</b></details>`;
      }).join(''):'';
    };
    $('drawerBody').onchange=e=>{
      const n=Number(e.target.dataset.version);
      if(!i.versions[n]) return;
      if(e.target.checked) choices.add(n); else choices.delete(n);
      update();
    };
    update();
    $('drawerBody').querySelector('input')?.focus();
  }

  function inspect(i) {
    if (!i) return;
    const canClean=eligible(i);
    let models='';
    if (i.branch) models+=detail('ai.branch',i.branch);
    if (i.versions?.length) {
      models+=button('simulate','model.try','')+detail('ai.common',bytes(i.sharedBytes)+' · '+t('ai.ref'))+
        `<h3>${esc(t('ai.versions'))} · ${i.versions.length} / ${i.versionCount}</h3>`+
        i.versions.map(v=>`<p class="model-version"><b>${esc(v.name)}</b><br>${bytes(v.total)} · ${esc(t('ai.common'))} ${bytes(v.common)}${v.incomplete?' · '+esc(t('ai.missing')):''}</p>`).join('');
    } else if (i.tags?.length) models+=detail('ai.tags',i.tags.join(' · '));
    if (i.downloads?.files) models+=detail('ai.downloads',t('an.filesN',{n:i.downloads.files})+' · '+bytes(i.downloads.size));
    if(i.kind==='model' && !i.versions?.length) models+=detail('model.unsure',t('model.explain'));
    if(i.pendingFiles?.length) models+=`<p>${esc(t('model.note'))}</p>`+i.pendingFiles.map((file,n)=>
      `<button class="pair-path" data-pending="${n}">${desktop.glyph('folder-open')}<span>${esc(file.path.slice(i.path.length+1))} · ${bytes(file.size)}<br>${esc(t('model.'+modelUsage.status(file)))} · ${date(file)}</span></button>`).join('');
    if (i.weights?.length) {
      models+=`<h3>${esc(t('ai.weights'))}</h3>`+i.weights.map((file,n)=>
        `<button class="pair-path" data-weight="${n}">${desktop.glyph('folder-open')}
          ${esc(file.path.slice(i.path.length+1))} · ${bytes(file.size)} ${file.pending?esc(t('ai.pending'))+' · '+date(file):''}</button>`).join('');
    }
    const body=`${source(i)}<div class="surface drawer-stat">${risk(i)}<strong>${bytes(i.size)}</strong>
      <p>${esc(t('summary.estimate'))} · ${bytes(i.reclaimable)}</p><p>${esc(t('ai.modified'))} · ${date(i)}</p></div>`+
      detail('ai.path',i.path)+detail('ai.reason',t('ai.reason.'+i.kind)+(i.git?' '+t('ai.git.'+i.git):''))+
      detail('ai.effect',canClean?t('ai.noAuto'):i.kind==='model'?t('ai.original',{tool:i.tool}):t('ai.readonly'))+models+
      `<div class="drawer-actions">${button('reveal','ai.open')}${i.group==='projects'?button('ignore','ai.ignore'):''}
      ${canClean && tab!=='suggestions'?button('select',selected.has(i.id)?'ai.unselect':'ai.select',''):''}</div>`;
    open(t('ai.details'),body,b=>{
      if (b.dataset.action==='simulate') return compareVersions(i);
      if (b.hasAttribute('data-pending')) return window.dw.revealPath(i.pendingFiles[Number(b.dataset.pending)].path);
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
        clearTimeout(expiryTimer);
        expiryTimer=setTimeout(()=>render(),Math.max(1,res.expires-Date.now()+5));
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
    if(notice && notice!=='cancelled') issues.remember({operation:'ai',reason:notice,failed:1});
    return !notice;
  }

  async function clean(list=chosen()) {
    if (!list.length || job || !data) return;
    if (Date.now()>=data.expires) { notice='stale';render();return; }
    const snapshot=data;
    const bodyHtml=`<div class="drawer-stat surface">${esc(t('summary.estimate'))}<strong>${bytes(desktop.sum(list,'reclaimable'))}</strong></div>`+
      list.map(i=>`<div class="config-row">${source(i)}<b>${bytes(i.reclaimable)}</b></div>`).join('')+
      `<p>${esc(t('ai.noAuto'))}</p>`;
    if (!await confirmDialog({title:t('ai.confirm'),bodyHtml})) return;
    if (snapshot!==data || job) {notice='stale';render();return;}
    job='clean';
    issues.mark('ai.confirm');
    showProgress(t('ai.checking'));
    $('cleanDial').hidden=false;
    desktop.dial('clean',0,list.length);
    try {
      const result=await window.dw.aiClean(snapshot.batch,list.map(i=>i.id));
      if (result.error) {
        $('pTitle').textContent=t('ai.'+result.error);
        issues.result({operation:'ai',reason:result.error,selected:list.length,failed:1},[]);
        return;
      }
      const skipped=desktop.sum(result.results,'skipped');
      $('pTitle').textContent=t(skipped?'ai.incomplete':'ai.complete');
      $('pResult').textContent=result.removed?bytes(result.bytes):t('ai.noChange');
      $('pResult').classList.toggle('partial',!!skipped);
      $('pResult').hidden=false;
      logLine(t('ai.removed',{n:result.removed,size:bytes(result.bytes)}));
      if (result.delta!==null) logLine(t('ai.delta',{size:desktop.signed(result.delta)}));
      if (skipped) {
        logLine(t('ai.skipped',{n:skipped}));
        issues.result({operation:'ai',reason:'partial',selected:list.length,skippedItems:result.results.filter(i=>i.skipped).length},[]);
      }
      for (const r of result.results) if (r.busy) logLine(t('ai.idle',{tool:r.tool}));
    } catch (error) {
      $('pTitle').textContent=t('ai.incomplete');
      logLine(t('ai.warning'));
      issues.result({operation:'ai',reason:'failed',selected:list.length,code:issues.category(error)},[]);
    }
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
    $('aiUsage').onclick=usage;
    $('aiTabs').onclick=e=>{
      const b=e.target.closest('[data-ai-tab]');
      if (!b) return;
      tab=b.dataset.aiTab;
      filter='';
      selected.clear();
      limit=100;
      safeOnly=false;
      render();
    };
    $('aiFilter').onclick=()=>{safeOnly=!safeOnly; render();};
    $('aiSource').querySelector('button').onclick=()=>{filter='';render();};
    $('aiSelect').onclick=()=>{items().filter(i=>eligible(i) && (!filter || i.tool===filter)).forEach(i=>selected.add(i.id));selection();};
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
      if (b.dataset.suggestion) {
        const item=items().find(i=>i.id===b.dataset.suggestion && eligible(i));
        if (item && data.suggestions.some(s=>s.id===item.id)) clean([item]);
      }
      if (b.dataset.item) inspect(items().find(i=>i.id===b.dataset.item));
      if (b.dataset.pair) inspectPair(groups()[Number(b.dataset.pair)]);
      if (b.dataset.action==='compare') scan(true);
      if (b.dataset.action==='more') { limit+=100; render(); }
    };
    $('drawerClose').onclick=()=>$('inspector').close();
    $('aiFolders').onclick=$('setFolders').onclick=()=>config();
    $('aiRescan').onclick=()=>scan();
    $('stopScan').onclick=()=>window.dw.aiCancel();
    $('aiClean').onclick=()=>clean();
    window.dw.onAIProgress(p=>{
      if (job==='clean') {
        setLive(p.tool);
        setProgress((p.count-1)/p.total);
        desktop.dial('clean',p.count-1,p.total);
      }
      else if (!p.done) $('scanMessage').textContent=t(job==='compare'?'ai.comparing':'ai.running',{n:p.count,tool:p.tool});
    });
  }
  function focusItem(id) {
    const item=items().find(i=>i.id===id);
    if (!item || job) return;
    filter=''; tab=item.group; safeOnly=false; selected.clear();
    render();
    inspect(item);
  }
  return {wire,render,scan,filterSource,focusItem,data:()=>data,running:()=>!!job};
})();
