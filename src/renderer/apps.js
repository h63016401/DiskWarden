'use strict';
const appsView = (() => {
  const el=id=>document.getElementById(id);
  const label=(key,vars)=>t('apps.'+key,vars);
  const glyph=name=>desktop.glyph(name);
  let all, current, result, message, busy, vault, locks, progress, summary, warning;
  let mode='installed',orphans=[],icons={},stopping=false,loadingIcons=false;
  const batch=new Set();
  const picked=new Set();
  const removed=new Set();
  const sum=items=>items.reduce((total,i)=>total+(i.size||0),0);
  const tile=a=>`<i class="app-tile" data-icon-id="${a.id}" data-tone="${a.name.codePointAt(0)%4}">${icons[a.id]
    ? `<img src="${icons[a.id]}" alt="">` : esc(Array.from(a.name)[0])}</i>`;
  async function loadIcons() {
    if (loadingIcons) return;
    loadingIcons=true;
    try {
      const before=all,others=orphans;
      const images=await window.dw.appIcons();
      Object.assign(icons,images);
      for (const tile of document.querySelectorAll('[data-icon-id]')) {
        if (images[tile.dataset.iconId]) tile.innerHTML=`<img src="${images[tile.dataset.iconId]}" alt="">`;
      }
      if (before!==all || others!==orphans) setTimeout(loadIcons,0);
    } catch { /* fallback initials stay visible */ }
    finally { loadingIcons=false; }
  }
  const fact=(name,value)=>`<div><dt>${label(name)}</dt><dd>${esc(value||label('unknown'))}</dd></div>`;
  const action=(id,key,icon,style='')=>`<button id="${id}" class="btn ${style}">${glyph(icon)}${label(key)}</button>`;
  const selected=()=>result?.items.filter(i=>picked.has(i.token)) || [];
  function choose(app) {
    current=app;
    result=message=locks=null;
    picked.clear();
  }

  function details(a) {
    const installed=!removed.has(a.id);
    const via=a.method==='settings'?'settingsBtn':a.method;
    const canForce=a.force && (!result || result.force);
    return `<header class="app-heading">${tile(a)}
        <div><h2>${esc(a.name)}</h2><small>${esc([a.running?label('inUse'):null,a.publisher,a.version].filter(Boolean).join(' · '))}</small></div>
        ${installed?'':`<span>${glyph('circle-check')}${label(a.uncertain?'unknownOwner':'removed')}</span>`}</header>
      ${mode==='orphans'?`<p class="orphan-hint">${label(a.uncertain?'unverified':'known')}</p>`:''}
      ${result || !installed?'':`<dl class="app-facts">
        ${fact('scope',label(a.scope==='user'?'user':'machine'))}${fact('method',label(via))}
        ${fact('location',a.dir)}
      </dl><p>${label(a.method==='settings'?'manual':'prefer')}</p>`}
      <div class="app-actions">
        ${installed?action('appRemove','remove','package'):''}
        ${action('appScan',result?'rescan':'scan','scan-line','ghost')}
      </div>
      ${installed?`<div class="app-force">
        ${canForce?action('appForce','force','shield-check','ghost small'):glyph('lock-keyhole')}
        <p>${label(canForce?'forceHint':'limit')}</p></div>`:''}
      ${result?findings(result):''}`;
  }

  function findings(r) {
    return `<div class="app-results">
      <div class="app-actions"><h2>${label(r.installed?'review':'leftovers')}</h2>
        <small>${label('total',{n:r.items.length,size:bytes(sum(r.items))})}</small></div>
      <p>${label(r.installed?'preview':r.items.length?'data':'none')}</p>
      ${r.items.map((item,i)=>`<div class="app-item">
        <label>${item.locked?glyph('lock-keyhole'):`<input type="checkbox" data-left="${i}" ${picked.has(item.token)?'checked':''}>`}
          <span><strong>${label(item.kind)}</strong><small>${item.token?label('files',{n:item.files})+' · '+bytes(item.size):label('locked')}</small>
            <code>${esc(item.dir)}</code></span>
        </label>
        ${item.token?`<button class="link" data-locks="${i}">${label('locks')}</button><button class="btn ghost icon-only" data-reveal="${i}" title="${label('reveal')}" aria-label="${label('reveal')}">${glyph('folder-open')}</button>`:''}
      </div>`).join('')}
      ${locks?`<div class="lock-list"><strong>${label('checked',{n:locks.checked})}</strong>
        <code>${esc(locks.dir)}</code>
        ${locks.holders.map(p=>`<div>${glyph('cpu')}${esc(p.name || p.service || '—')} <small>PID ${esc(p.pid)}</small></div>`).join('') || label('unlocked')}
        <p>${label(locks.partial?'limited':'lockHint')}</p></div>`:''}
      ${r.items.some(i=>!i.locked)?`<footer class="app-actions"><small id="appSelected"></small>
        ${action('appRecycle','hold','files','small')}</footer>`:''}
    </div>`;
  }

  function selection() {
    if (!el('appSelected')) return;
    el('appSelected').textContent=label('selected',{n:picked.size,size:bytes(sum(selected()))});
    el('appRecycle').disabled=!picked.size;
  }
  function render() {
    if (!all && !busy && !message) return;
    const q=el('appQuery'),orphan=mode==='orphans',multi=mode==='batch',recover=mode==='recovery';
    for (const btn of el('appTabs').children) {
      btn.disabled=!!busy;
      btn.classList.toggle('active',btn.dataset.appTab===mode);
      btn.setAttribute('aria-pressed',String(btn.dataset.appTab===mode));
    }
    el('appGrid').hidden=recover;
    el('vaultView').hidden=!recover;
    el('appPick').hidden=el('orphanSearch').hidden=!orphan;
    el('appSort').hidden=orphan;
    el('appNotice').hidden=!warning && !(recover && (busy || message));
    el('appNotice').textContent=label(recover && (busy || message) || warning || 'loading');
    if (recover) renderVault();
    q.placeholder=label(orphan?'exact':'search');
    q.setAttribute('aria-label',q.placeholder);
    q.title=q.placeholder;
    const filter=q.value.toLowerCase().trim();
    const rows=orphan?[...orphans]:(all||[]).filter(a=>(a.name+' '+a.publisher).toLowerCase().includes(filter));
    if (el('appSort').value==='name') rows.sort((a,b)=>a.name.localeCompare(b.name));
    if (!recover && !multi && !rows.includes(current) && (rows.length || current)) choose(rows[0]);
    el('appCount').nextElementSibling.textContent=label(orphan?'locations':'size');
    el('appCount').textContent=label('count',{n:rows.length});
    const scroll=el('appRows').scrollTop;
    el('appRows').innerHTML=rows.map(a=>`<button data-app="${a.id}" aria-pressed="${multi?batch.has(a.id):a===current}"
      ${multi && (a.method==='settings'||removed.has(a.id))?'disabled':''}>
      ${multi?`<i class="queue-check">${batch.has(a.id)?glyph('check'):''}</i>`:''}
      ${tile(a)}<span><b>${esc(a.name)}</b><small>${a.running?esc(label('inUse'))+' · ':''}${esc(a.publisher||a.version||label('unknown'))}</small></span>
      <span>${orphan?a.locations:removed.has(a.id)?label('removed'):multi&&a.method==='settings'?'—':a.size?bytes(a.size):'—'}</span></button>`).join('');
    el('appRows').classList.toggle('queue-rows',multi);
    el('appRows').scrollTop=scroll;
    el('appMessage').hidden=!(busy || message);
    el('appMessage').textContent=busy || message ? label(busy || message) : '';
    el('appMessage').classList.toggle('app-pending',!!busy);
    el('appDetail').innerHTML=multi?batchView():current?details(current):busy||message?'':`<p>${label(orphan?'noOrphans':'empty')}</p>`;
    selection();
    for (const part of ['appsSettings','appsRefresh','appQuery','appSort','appPick','orphanSearch']) el(part).disabled=!!busy;
    el('appRows').inert=el('vaultView').inert=!!busy;
    el('appDetail').inert=!!busy && !progress;
  }

  function batchView() {
    const entries=summary?.entries || [...batch].map(id=>({id}));
    const apps=entries.map(e=>all.find(a=>a.id===e.id));
    return `<div class="app-heading">${glyph('package')}<h2>${label('queue',{n:entries.length})}</h2></div>
      <p class="orphan-hint">${label(summary?'batchDone':'batchHint',{n:summary?.skipped||0})}</p>
      <div class="batch-list">${entries.map(({id,status,removed:done,folders},i)=>`<div>${tile(apps[i])}
        <span>${esc(apps[i].name)}<small>${label(status || (id===progress?.id?'working':progress&&i<progress.done?'removed':'queued'))}</small></span>
        ${done?`<button class="link" data-review="${id}">${label('reviewCount',{n:folders})}</button>`:''}</div>`).join('')}</div>
      <div class="app-actions">${progress?`<button class="btn ghost" id="appStop" ${stopping?'disabled':''}>${label(stopping?'stopping':'stop')}</button>`:
        summary?action('batchClear','newQueue','refresh-cw','ghost'):
        `<button class="btn" id="batchStart" ${!batch.size?'disabled':''}>${label('startBatch',{n:batch.size})}</button>`}</div>`;
  }

  function renderVault() {
    const host=el('vaultView');
    if (!vault) { host.innerHTML=''; return; }
    const date=t=>new Date(t).toLocaleDateString(state.lang);
    const waiting=vault.records.filter(r=>r.status==='held');
    host.innerHTML=`<header><div><h2>${label('heldSize',{size:bytes(sum(waiting)),n:waiting.length})}</h2>
        <p>${label('vaultHint')}</p></div>
        <label>${label('retention')}<select class="sel" id="vaultDays">
        ${[7,14,30].map(n=>`<option value="${n}" ${vault.days===n?'selected':''}>${label('days',{n})}</option>`).join('')}</select></label></header>
      ${vault.records.map(r=>`<article>
        <i class="app-tile">${glyph(r.registration?'package':'folder')}</i>
        <div><b>${esc(r.name)}</b> · ${label(r.kind)} <small>${bytes(r.size)} · ${label('files',{n:r.files})}</small>
          <code>${esc(r.dir)}</code>
          <small>${date(r.at)} · ${label(r.status)} ${r.status==='held'?' · '+label(r.expired?'dueNow':'due',{date:date(r.due)}):r.changed?' · '+date(r.changed):''}</small>
        </div>
        <div class="app-actions">${r.status==='held'?`<button class="link" data-bin="${r.id}">${label('bin')}</button>`:''}
        ${['held','registration'].includes(r.status)?`<button class="btn ghost small" data-restore="${r.id}">${label('restore')}</button>`:''}</div>
      </article>`).join('')||`<p class="empty-vault">${label('vaultEmpty')}</p>`}`;
  }

  async function run(stage,fn) {
    if (busy) return;
    busy=stage;
    message=null;
    render();
    try {
      const res=await fn();
      if (res?.error) {
        message=res.error;
        issues.remember({operation:'apps',reason:message,failed:1});
        result=null;
        locks=null;
        if (current && stage==='moving' && ['running','denied'].includes(message)) {
          const fresh=await window.dw.appScan(current.id);
          if (fresh?.items) result=fresh;
        }
        picked.clear();
      } else if (res?.holders) {
        locks=res;
      } else if (res?.records) {
        vault=res;
        message=res.notice;
      } else if (res?.entries) {
        summary=res;
        for (const entry of res.entries) if (entry.removed) removed.add(entry.id);
        batch.clear();
      } else if (res?.items && stage==='orphanScan') {
        orphans=res.items;
        if (res.query) el('appQuery').value=res.query;
        for (const a of orphans) {
          removed.add(a.id);
          const known=all?.find(item=>!a.uncertain && item.name===a.name && item.publisher===a.publisher);
          if (known && icons[known.id]) icons[a.id]=icons[known.id];
        }
        warning=res.partial?'incomplete':null;
        choose(orphans[0]);
        loadIcons();
      } else if (res?.items) {
        if (stage==='loading') {
          all=res.items;
          batch.clear();
          icons={};
          orphans=[];
          summary=null;
          warning=res.unavailable?'vaultUnavailable':null;
          loadIcons();
          removed.clear();
          for (const app of all) if (app.removed) removed.add(app.id);
          choose(null);
        } else {
          result=res;
          locks=null;
          message=res.notice;
          picked.clear();
          if (res.installed) removed.delete(current.id);
          else removed.add(current.id);
        }
      }
    } catch {
      result=null;
      picked.clear();
      message='failed';
    } finally {
      busy=null;
      progress=null;
      render();
      if (stage==='checking') el('appDetail').querySelector('.lock-list')?.scrollIntoView({block:'nearest'});
    }
  }

  const refresh=()=>run('loading',()=>window.dw.installedApps());
  const scan=()=>run('scanning',()=>window.dw.appScan(current.id));
  function confirm(title,body,key,items=[]) {
    const app=current && mode!=='recovery' ? '<div class="app-heading">'+tile(current)+'<b>'+esc(current.name)+'</b></div>' : '';
    return confirmDialog({title,yesLabel:label(key),bodyHtml:app+
      `<div class="c-warn">${esc(body)}</div><div class="app-paths">${items.map(i=>
        `<code>${esc(i.dir)}</code> · ${bytes(i.size)}`).join('<br>')}</div>`});
  }

  const findOrphans=(pick=false)=>run('orphanScan',()=>window.dw.appOrphans(el('appQuery').value.trim(),pick));
  function switchTab(next) {
    if (busy) return;
    const old=mode;
    mode=next;
    choose(null);
    warning=null;
    el('appQuery').value='';
    if (mode==='recovery') return run('loading',()=>window.dw.appRecovery());
    if (mode==='orphans') return findOrphans();
    if (old==='recovery' || !all) return refresh();
    render();
  }
  el('appTabs').onclick=e=>{ if (e.target.dataset.appTab) switchTab(e.target.dataset.appTab); };
  el('appsRefresh').onclick=()=>mode==='recovery'?switchTab(mode):mode==='orphans'?findOrphans():refresh();
  el('orphanSearch').onclick=()=>findOrphans();
  el('appPick').onclick=()=>findOrphans(true);
  el('appQuery').onkeydown=e=>{if (mode==='orphans' && e.key==='Enter' && !e.isComposing) findOrphans();};
  el('vaultView').onchange=e=>run('loading',()=>window.dw.appRecovery(Number(e.target.value)));
  el('vaultView').onclick=async e=>{
    const btn=e.target.closest('button');
    if (!btn || busy) return;
    const op=btn.dataset.bin?'bin':'restore',id=btn.dataset.bin || btn.dataset.restore;
    const record=vault.records.find(r=>r.id===id);
    if (!await confirm(record.name,label(op+'Hint'),op,[record])) return;
    return run('moving',()=>window.dw.appRecover(id,op));
  };
  window.dw.onAppProgress?.(info=>{progress=info;render();});
  el('appsSettings').onclick=()=>run('loading',()=>window.dw.appsSettings());
  el('appQuery').oninput=el('appSort').onchange=()=>{render();el('appRows').scrollTop=0;};
  el('appRows').onclick=e=>{
    const row=e.target.closest('[data-app]');
    if (!row || row.dataset.app===current?.id || busy) return;
    if (mode==='batch') {
      summary=null;
      const id=row.dataset.app;
      if (batch.has(id)) batch.delete(id);
      else if (batch.size<30) batch.add(id);
      render();
      el('appRows').querySelector('[data-app="'+id+'"]')?.focus({preventScroll:true});
      return;
    }
    choose((mode==='orphans'?orphans:all).find(a=>a.id===row.dataset.app));
    render();
    el('appRows').querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
  };
  el('appDetail').onchange=e=>{
    if (!e.target.matches('[data-left]')) return;
    const token=result.items[e.target.dataset.left].token;
    if (e.target.checked) picked.add(token); else picked.delete(token);
    selection();
  };
  el('appDetail').onclick=async e=>{
    const button=e.target.closest('button');
    if (!button) return;
    if (button.id==='appStop') {
      stopping=true;
      render();
      return window.dw.appStop();
    }
    if (busy) return;
    if (button.id==='batchClear') { summary=null;render();return; }
    if (button.dataset.review) {
      switchTab('installed');
      choose(all.find(a=>a.id===button.dataset.review));
      return scan();
    }
    if (button.id==='batchStart') {
      const ids=[...batch];
      if (!ids.length || !await confirmDialog({title:label('startBatch',{n:ids.length}),yesLabel:label('remove'),
        bodyHtml:'<p>'+label('batchHint')+'</p><div class="batch-list">'+ids.map(id=>{
          const a=all.find(i=>i.id===id);
          return '<div>'+tile(a)+'<span>'+esc(a.name)+'<small>'+esc(a.publisher)+'</small></span></div>';
        }).join('')+'</div>'})) return;
      stopping=false;
      return run('wait',()=>window.dw.appBatch(ids));
    }
    if (!current) return;
    const {id,name}=current;
    if (button.hasAttribute('data-locks')) {
      const token=result.items[button.dataset.locks].token;
      return run('checking',()=>window.dw.appLocks(id,token));
    }
    if (button.hasAttribute('data-reveal')) {
      const token=result.items[button.dataset.reveal].token;
      return run('scanning',()=>window.dw.appReveal(id,token));
    }
    if (button.id==='appScan') return scan();
    if (button.id==='appRemove') {
      const manual=current.method==='settings';
      if (!await confirm(label('confirm',{name}),label(manual?'manual':'prefer'),manual?'settingsBtn':'remove')) return;
      return run(manual?'scanning':'wait',()=>window.dw.appUninstall(id));
    }
    if (button.id==='appForce') {
      if (!result) await scan();
      if (!result?.force || current?.id!==id || state.view!=='apps') {
        if (!message && result?.installed) { message='unsafe'; render(); }
        return;
      }
      const folder=result.items.find(i=>i.token===result.force);
      if (!await confirm(label('confirmForce',{name}),label('warning'),'force',[folder])) return;
      return run('moving',()=>window.dw.appForce(id,folder.token));
    }
    if (button.id==='appRecycle') {
      const items=selected();
      if (!items.length || !await confirm(label('confirmMove',{n:items.length,size:bytes(sum(items))}),
          label('holdHint'),'hold',items)) return;
      return run('moving',()=>window.dw.appRecycle(id,items.map(i=>i.token)));
    }
  };
  async function index(){
    if (!all && !busy) await refresh();
    return (all||[]).filter(a=>!removed.has(a.id));
  }
  async function focusApp(app){
    if (busy) return;
    await switchTab('installed');
    el('appQuery').value=app.name;
    choose(all?.find(a=>a.id===app.id));
    render();
    el('appQuery').focus();
  }
  return { render,index,focusApp, open:()=>all || busy ? render() : refresh() };
})();
