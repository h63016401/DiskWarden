'use strict';
const appsView = (() => {
  const el=id=>document.getElementById(id);
  const label=(key,vars)=>t('apps.'+key,vars);
  const glyph=name=>desktop.glyph(name);
  let all, current, result, message, busy;
  const picked=new Set();
  const removed=new Set();
  const sum=items=>items.reduce((total,i)=>total+(i.size||0),0);
  const tile=a=>`<i class="app-tile" data-tone="${a.name.codePointAt(0)%4}">${esc(Array.from(a.name)[0])}</i>`;
  const fact=(name,value)=>`<div><dt>${label(name)}</dt><dd>${esc(value||label('unknown'))}</dd></div>`;
  const action=(id,key,icon,style='')=>`<button id="${id}" class="btn ${style}">${glyph(icon)}${label(key)}</button>`;
  const selected=()=>result?.items.filter(i=>picked.has(i.token)) || [];
  function choose(app) {
    current=app;
    result=message=null;
    picked.clear();
  }

  function details(a) {
    const installed=!removed.has(a.id);
    const via=a.method==='settings'?'settingsBtn':a.method;
    const canForce=a.force && (!result || result.force);
    return `<header class="app-heading">${tile(a)}
        <div><h2>${esc(a.name)}</h2><small>${esc([a.publisher,a.version].filter(Boolean).join(' · '))}</small></div>
        ${installed?'':`<span>${glyph('circle-check')}${label('removed')}</span>`}</header>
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
        ${item.token?`<button class="btn ghost icon-only" data-reveal="${i}" title="${label('reveal')}" aria-label="${label('reveal')}">${glyph('folder-open')}</button>`:''}
      </div>`).join('')}
      ${r.items.some(i=>!i.locked)?`<footer class="app-actions"><small id="appSelected"></small>
        ${action('appRecycle','recycling','files','small')}</footer>`:''}
    </div>`;
  }

  function selection() {
    if (!el('appSelected')) return;
    el('appSelected').textContent=label('selected',{n:picked.size,size:bytes(sum(selected()))});
    el('appRecycle').disabled=!picked.size;
  }
  function render() {
    if (!all && !busy && !message) return;
    const q=el('appQuery');
    q.placeholder=label('search');
    const filter=q.value.toLowerCase().trim();
    const rows=(all||[]).filter(a=>(a.name+' '+a.publisher).toLowerCase().includes(filter));
    if (el('appSort').value==='name') rows.sort((a,b)=>a.name.localeCompare(b.name));
    if (!rows.includes(current) && (rows.length || current)) choose(rows[0]);
    el('appCount').textContent=label('count',{n:rows.length});
    const scroll=el('appRows').scrollTop;
    el('appRows').innerHTML=rows.map(a=>`<button data-app="${a.id}" aria-pressed="${a===current}">
      ${tile(a)}<span><b>${esc(a.name)}</b><small>${esc(a.publisher||a.version||label('unknown'))}</small></span>
      <span>${removed.has(a.id)?label('removed'):a.size?bytes(a.size):'—'}</span></button>`).join('');
    el('appRows').scrollTop=scroll;
    el('appMessage').hidden=!(busy || message);
    el('appMessage').textContent=busy || message ? label(busy || message) : '';
    el('appMessage').classList.toggle('app-pending',!!busy);
    el('appDetail').innerHTML=current?details(current):busy||message?'':`<p>${label('empty')}</p>`;
    selection();
    for (const part of ['appsSettings','appsRefresh','appQuery','appSort']) el(part).disabled=!!busy;
    el('appRows').inert=el('appDetail').inert=!!busy;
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
        result=null;
        picked.clear();
      } else if (res?.items) {
        if (stage==='loading') {
          all=res.items;
          removed.clear();
          for (const app of all) if (app.removed) removed.add(app.id);
          choose(null);
        } else {
          result=res;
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
      render();
    }
  }

  const refresh=()=>run('loading',()=>window.dw.installedApps());
  const scan=()=>run('scanning',()=>window.dw.appScan(current.id));
  function confirm(title,body,key,items=[]) {
    return confirmDialog({title,yesLabel:label(key),bodyHtml:
      `<div class="c-warn">${esc(body)}</div><div class="app-paths">${items.map(i=>
        `<code>${esc(i.dir)}</code> · ${bytes(i.size)}`).join('<br>')}</div>`});
  }

  el('appsRefresh').onclick=refresh;
  el('appsSettings').onclick=()=>run('loading',()=>window.dw.appsSettings());
  el('appQuery').oninput=el('appSort').onchange=()=>{render();el('appRows').scrollTop=0;};
  el('appRows').onclick=e=>{
    const row=e.target.closest('[data-app]');
    if (!row || row.dataset.app===current?.id || busy) return;
    choose(all.find(a=>a.id===row.dataset.app));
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
    if (!current || busy || !button) return;
    const {id,name}=current;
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
          label('data'),'recycling',items)) return;
      return run('moving',()=>window.dw.appRecycle(id,items.map(i=>i.token)));
    }
  };
  return { render, open:()=>all || busy ? render() : refresh() };
})();
