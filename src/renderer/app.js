'use strict';
// Renderer. No Node access here — everything goes through window.dw.

const $ = (id) => document.getElementById(id);
const state = {
  scan: null,
  selected: new Set(),
  settings: null,
  busy: false,
  view: 'overview',
  lang: 'en',
  catalogues: null,
};

/** Translate in the renderer's current language. Falls back to English, then
 *  to the key, so a missing string is visible rather than blank. */
function t(key, vars) {
  const tables = state.catalogues || {};
  let s = (tables[state.lang] || {})[key];
  if (s === undefined) s = (tables.en || {})[key];
  if (s === undefined) return key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  }
  return s;
}

/** Resolve an item's display name/description from the keys the scanner sent.
 *  Keeping keys (not text) on the wire is what lets a language switch repaint
 *  instantly instead of forcing a rescan. */
function itemName(i) {
  return i.nameKey ? t(i.nameKey, i.nameVars) : i.name || i.id;
}
function itemDetail(i) {
  if (!i.detailKey) return i.detail || '';
  const base = t(i.detailKey, i.detailVars);
  return i.partial ? t('detail.partial', { base }) : base;
}

/** Apply every data-i18n binding in the static markup. */
function applyStaticI18n() {
  document.documentElement.lang = state.lang;
  for (const el of document.querySelectorAll('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n);
  }
  // data-i18n-text is for elements that also contain markup (the nav buttons
  // wrap an SVG icon). Replacing textContent there would delete the icon, so
  // only the text nodes are rewritten.
  for (const el of document.querySelectorAll('[data-i18n-text]')) {
    const label = t(el.dataset.i18nText);
    const textNode = [...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
    if (textNode) textNode.textContent = label;
    else el.appendChild(document.createTextNode(label));
  }
  // Icon-only buttons carry their label as a tooltip.
  for (const el of document.querySelectorAll('[data-i18n-title]')) {
    el.title = t(el.dataset.i18nTitle);
    el.setAttribute('aria-label', el.title);
  }
}

function bytes(n) {
  const v = Number(n) || 0;
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let i = 0;
  let x = Math.abs(v);
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i += 1; }
  return `${x.toFixed(x >= 100 || i === 0 ? 0 : x >= 10 ? 1 : 2)} ${u[i]}`;
}

const RISK_KEY = { safe: 'risk.safe', review: 'risk.review', danger: 'risk.danger' };
const GROUP_KEY = { docker: 'group.docker', vhdx: 'group.vhdx', windows: 'group.windows', dev: 'group.dev' };
const GROUP_ORDER = { docker: 0, vhdx: 1, windows: 2, dev: 3 };

// ------------------------------------------------------------------ render --

function visibleItems() {
  const all = state.scan?.items || [];
  if (state.view === 'docker') return all.filter((i) => i.group === 'docker' || i.group === 'vhdx');
  if (['windows','dev'].includes(state.view)) return all.filter(i => i.group === state.view);
  return all;
}

function renderCards() {
  const box = $('cards');
  const s = state.scan;
  if (!s) { box.innerHTML = ''; return; }

  const vhdx = s.items.filter((i) => i.group === 'vhdx');
  const vhdxFile = vhdx.reduce((a, b) => a + (b.fileSize || 0), 0);
  const vhdxSlack = vhdx.reduce((a, b) => a + b.size, 0);
  const dockerSum = s.items.filter((i) => i.group === 'docker').reduce((a, b) => a + b.size, 0);
  const winSum = overviewData.amounts(s.items.filter(i=>i.group==='windows')).host;
  const devItems = s.items.filter((i) => i.group === 'dev');
  const devSum = overviewData.amounts(devItems).host;

  const cards = [];
  if (vhdxFile > 0 && ['overview','docker'].includes(state.view)) {
    cards.push(`<div class="card hi"><div class="c-l">${esc(t('card.vhdx'))}</div>
      <div class="c-v mono">${bytes(vhdxFile)}</div>
      <div class="c-s">${esc(t('card.vhdx.sub', { size: bytes(vhdxSlack) }))}</div></div>`);
  }
  if (['overview','docker'].includes(state.view)) cards.push(`<div class="card"><div class="c-l">${esc(t('card.docker'))}</div>
    <div class="c-v mono">${bytes(dockerSum)}</div>
    <div class="c-s">${esc(s.docker.available ? t('card.docker.running', { n: s.docker.stats.running }) : t('card.docker.off'))}</div></div>`);
  if (['overview','windows'].includes(state.view)) cards.push(`<div class="card"><div class="c-l">${esc(t('card.windows'))}</div>
    <div class="c-v mono">${bytes(winSum)}</div>
    <div class="c-s">${esc(t('card.windows.sub'))}</div></div>`);
  if (state.view === 'dev' || state.view === 'overview' && devSum > 0) {
    cards.push(`<div class="card"><div class="c-l">${esc(t('card.dev'))}</div>
      <div class="c-v mono">${bytes(devSum)}</div>
      <div class="c-s">${esc(t('card.dev.sub', { n: devItems.length }))}</div></div>`);
  }
  if (s.drive) {
    const pct = (s.drive.free / s.drive.total) * 100;
    let trendLine = esc(t('card.drive.sub', { total: bytes(s.drive.total), pct: pct.toFixed(0) }));
    if (s.trend && Math.abs(s.trend.deltaBytes) > 100 * 1024 * 1024) {
      const d = s.trend.deltaBytes;
      const arrow = d < 0 ? '↓' : '↑';
      const cls = d < 0 ? 'down' : 'up';
      trendLine = `<span class="${cls}">${esc(t('card.drive.trend', { arrow, size: bytes(Math.abs(d)), days: s.trend.days }))}</span>`;
    }
    cards.push(`<div class="card"><div class="c-l">${esc(t('card.drive', { letter: s.drive.letter }))}</div>
      <div class="c-v mono">${bytes(s.drive.free)}</div>
      <div class="c-s">${trendLine}</div></div>`);
  }
  box.innerHTML = cards.join('');
}

let lastRow;
function renderList() {
  const list = $('list');
  const items = visibleItems().slice().sort((a, b) => {
    if (a.group !== b.group) return (GROUP_ORDER[a.group] ?? 9) - (GROUP_ORDER[b.group] ?? 9);
    return b.size - a.size;
  });

  $('listEmpty').hidden = items.length > 0;
  let html = '';
  let lastGroup = null;

  for (const it of items) {
    if (it.group !== lastGroup) {
      lastGroup = it.group;
      html += `<div class="group-h">${esc(t(GROUP_KEY[it.group] || it.group))}</div>`;
    }
    const on = !it.partial && state.selected.has(it.id);
    const measure=it.partial?`<button class="btn ghost small row-btn" data-measure="${esc(it.id)}" ${state.busy?'disabled':''}>${esc(t('repair.deep'))}</button>`:'';
    const admin = it.needsAdmin ? `<span class="pill-admin">${esc(t('badge.admin'))}</span>` : '';
    // A virtual disk whose distro answered the used-space probe can also be
    // asked what is inside it. One that did not (stopped, not Docker's) cannot.
    const inside = it.group === 'vhdx' && it.inside && it.usedSize != null
      ? `<button class="btn small ghost row-btn" data-inside="${esc(it.id)}">${esc(t('vhdx.inside.btn'))}</button>`
      : '';
    html += `
      <div class="row ${on?'sel':''} ${it.partial?'incomplete-row':''}" data-id="${esc(it.id)}" ${it.partial?'role="group"':'role="checkbox" tabindex="0" aria-checked="'+on+'"'}>
        <span class="chk-l"><span class="chk ${on ? 'on' : ''}"></span></span>
        <div><div class="r-name">${esc(itemName(it))}${admin}${measure}</div>
             <div class="r-det">${esc(it.partial?t(['protected','unavailable'].includes(it.partialReason)?'repair.inaccessible':'repair.hint'):itemDetail(it))}${it.id==='docker.buildcache'?' · '+esc(t('devtools.'+state.settings.dockerRetention)):''}${inside}</div></div>
        <div class="r-size mono ta-r">${it.partial?'≥ ':''}${it.group==='docker'?esc(t('review.max',{size:bytes(it.size)})):bytes(it.size)}</div>
        <div class="ta-c"><span class="tag ${it.risk}">${esc(t(RISK_KEY[it.risk] || it.risk))}</span></div>
      </div>`;
  }
  list.innerHTML = html;
  syncSelectionUi();
}

// ------------------------------------------------------------ vhdx inside --

async function showVhdxInside(id) {
  const item = (state.scan?.items || []).find((i) => i.id === id);
  if (!item) return;
  const title = itemName(item);
  infoDialog({ title, bodyHtml: `<div class="inside-wait"><span class="spinner"></span> ${esc(t('vhdx.inside.loading'))}</div>` });
  const r = await window.dw.vhdxInside(id);
  if (!r.ok) {
    infoDialog({ title, bodyHtml: `<div class="c-warn">${esc(r.errorKey ? t(r.errorKey) : t('vhdx.inside.failed', { msg: r.errorText || '' }))}</div>` });
    return;
  }
  // Rows are sorted by size; the top one sets the bar scale. Paths are shown
  // relative to the mount so "/mnt/docker-desktop-disk/data/docker/overlay2"
  // reads as "data/docker/overlay2".
  const max = r.rows[0]?.size || 1;
  const rel = (p) => (r.mount === '/' ? p.slice(1) : p.slice(r.mount.length + 1)) || p;
  const list = r.rows
    .slice(0, 25)
    .map((row) => `<div class="inside-row" style="--w:${(row.size / max) * 100}%">
        <span class="inside-path mono">${esc(rel(row.path))}</span>
        <span class="inside-size mono">${bytes(row.size)}</span>
      </div>`)
    .join('');
  infoDialog({
    title,
    bodyHtml: `<div class="inside-sum">${esc(t('vhdx.inside.sum', { used: bytes(r.used || 0), mount: r.mount }))}</div><div class="inside-list">${list}</div>`,
  });
}

/** A confirm dialog with only a Close button — for read-only reports. */
function infoDialog({ title, bodyHtml }) {
  $('cTitle').textContent = title;
  $('cBody').innerHTML = bodyHtml;
  $('cYes').textContent = t('btn.done');
  $('cYes').className = 'btn';
  $('cNo').hidden = true;
  $('confirm').hidden = false;
  $('cYes').focus();
  $('cYes').onclick = () => {
    $('confirm').hidden = true;
    $('cNo').hidden = false;
    $('cYes').onclick = null;
  };
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function amountLabel(items) {
  const {host,internal,partial}=overviewData.amounts(items);
  if(partial) return t('review.partial');
  return [host?t('review.host',{size:bytes(host)}):'',internal?t('review.internal',{size:bytes(internal)}):''].filter(Boolean).join(' · ')||bytes(0);
}

function syncSelectionUi() {
  for(const button of $('list').querySelectorAll('[data-measure]')) button.disabled=state.busy;
  const items = visibleItems();
  const chosen = items.filter((i) => !i.partial && state.selected.has(i.id));
  const selectable=items.filter(i=>!i.partial && i.group!=='vhdx');
  const checked=chosen.length>0 && selectable.length>0 && selectable.every(i=>state.selected.has(i.id));

  $('btnClean').disabled = chosen.length === 0 || state.busy;
  $('btnClean').textContent = chosen.length
    ? t('btn.cleanAmount', { size: amountLabel(chosen) })
    : t('btn.clean');

  const bar = $('selbar');
  bar.hidden = items.length === 0;
  $('selText').textContent = t('sel.count', { sel: chosen.length, total: items.length, size: amountLabel(chosen) });

  const all = $('chkAll');
  all.setAttribute('aria-checked',chosen.length && !checked ? 'mixed' : String(checked));
  all.setAttribute('aria-label',t('list.item'));
  all.classList.toggle('on', checked);
  all.classList.toggle('part', chosen.length>0 && !checked);
}

function renderHead() {
  const s = state.scan;
  if (!s) return;
  const when = new Date(s.when).toLocaleTimeString(state.lang, {hour:'2-digit', minute:'2-digit'});
  $('kpiSub').textContent = t('summary.last', {drive:s.drive?.letter || '—',time:when});

  if (s.drive) {
    const pct = (s.drive.free / s.drive.total) * 100;
    $('driveLetter').textContent = s.drive.letter;
    $('drivePct').textContent = `${(100-pct).toFixed(0)}%`;
    $('driveFree').textContent = `${bytes(s.drive.free)} / ${bytes(s.drive.total)}`;
    const fill = $('driveFill');
    fill.style.width = `${Math.max(2, 100 - pct)}%`;
    fill.className = pct < 7 ? 'crit' : pct < 15 ? 'warn' : '';
  }
}

function renderAll() {
  desktop.render();
  developerView.render();
  appsView.render();
  aiView.render();
  renderHead();
  renderCards();
  renderList();
}

// ------------------------------------------------------------------ events --

function selectView(v) {
  state.view = v;
  state.selected.clear();
  document.querySelectorAll('.nav-i').forEach(n => {
    n.classList.toggle('on', n.dataset.view === v);
    if (n.dataset.view === v) n.setAttribute('aria-current','page');
    else n.removeAttribute('aria-current');
  });
  const target = $('view-'+v) || $('view-overview');
  document.querySelectorAll('.view').forEach(sec => sec.classList.toggle('on',sec === target));
  document.querySelector('.main').scrollTop = 0;
  desktop.expand(v !== 'overview');
  if (target === $('view-overview')) renderAll();
  if (v === 'history') { loadCleanHistory(); desktop.paintTrend(); storageView.load(); }
  if (v === 'history' || v === 'overview') desktop.refreshGrowth();
  if (v === 'ai') aiView.render();
  if (v === 'apps') appsView.open();
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-view],[data-goto]');
  if (b) selectView(b.dataset.view || b.dataset.goto);
});

$('list').addEventListener('click', (e) => {
  const measure=e.target.closest('[data-measure]');
  if(measure && !state.busy) return measureItem(measure);
  const inside = e.target.closest('[data-inside]');
  if (inside) {
    e.stopPropagation();
    showVhdxInside(inside.dataset.inside);
    return;
  }
  const row = e.target.closest('.row');
  if (!row || state.busy) return;
  const id = row.dataset.id;
  lastRow=id;
  if (state.selected.has(id)) state.selected.delete(id);
  else {
    const it=visibleItems().find(i=>i.id===id);
    if(it.partial) return row.querySelector('[data-measure]')?.focus();
    if(visibleItems().some(i=>state.selected.has(i.id) && (i.group==='vhdx')!==(it.group==='vhdx'))) state.selected.clear();
    state.selected.add(id);
  }
  renderList();
});

$('list').addEventListener('keydown',e=>{
  if (!e.target.matches('.row') || !['Enter',' '].includes(e.key)) return;
  e.preventDefault();
  const id=e.target.dataset.id;
  e.target.click();
  $('list').querySelector('[data-id="'+CSS.escape(id)+'"]')?.focus();
});

$('chkAll').addEventListener('click', () => {
  if (state.busy) return;
  const items = visibleItems().filter(i=>!i.partial && i.group!=='vhdx');
  const allOn = items.every((i) => state.selected.has(i.id));
  state.selected.clear();
  for (const i of items) {
    if (allOn) state.selected.delete(i.id);
    else state.selected.add(i.id);
  }
  renderList();
});

$('btnSelSafe').addEventListener('click', () => {
  if (state.busy) return;
  state.selected.clear();
  for (const i of visibleItems()) if (i.risk === 'safe' && !i.partial && i.group!=='vhdx') state.selected.add(i.id);
  renderList();
});

$('btnSelNone').addEventListener('click', () => {
  if (state.busy) return;
  state.selected.clear();
  renderList();
});

$('btnRescan').addEventListener('click', () => desktop.rescan());
$('btnClean').addEventListener('click', () => startClean());
$('auditProfile').addEventListener('click',async e=>{
  const button=e.currentTarget;
  button.disabled=true;
  try{
    const result=await window.dw.auditProfile();
    $('auditStatus').textContent=t('audit.'+result.status);
    $('auditCounts').textContent=result.files===undefined?'':t('audit.counts',result);
    $('profileResults').showModal();
  }catch{showBanner(t('audit.blocked'),'warn');}
  finally{button.disabled=false;}
});
$('openPreview').addEventListener('click',async e=>{
  const button=e.currentTarget;
  button.disabled=true;
  try{
    const status=await window.dw.openPreview().catch(()=>'blocked');
    if(status==='running')showBanner(t('preview.running'),'ok');
    else if(status!=='opened')showBanner(t('preview.blocked'),'warn');
  } finally {button.disabled=false;}
});
$('btnLogs').addEventListener('click', () => window.dw.openLogFolder());

// ------------------------------------------------------------------ actions --

async function doScan() {
  issues.mark('scan.start');
  state.busy = true;
  $('btnRescan').textContent = t('btn.rescanning');
  $('btnRescan').disabled = true;
  try {
    const res = await window.dw.scan();
    applyScan(res);
    hideBanner();
    issues.mark(res?.items?'scan.done':'scan.failed');
    return !!res?.items;
  } catch (e) {
    // A scan that throws used to leave an empty screen with no explanation.
    showBanner(t('err.scanFailed', { msg: e.message || e }),'error',{operation:'scan',reason:'scan',code:issues.category(e)});
  } finally {
    state.busy = false;
    $('btnRescan').textContent = t('btn.rescan');
    $('btnRescan').disabled = aiView.running();
    syncSelectionUi();
  }
}

function showBanner(msg, tone = 'error', problem=null) {
  const el = $('banner');
  if (!el) return;
  el.textContent = msg;
  if(problem) issues.attach(el,problem);
  // The banner started as an error-only surface; analysis reuses it to report
  // successful deletions, which should not be painted as a failure.
  el.classList.toggle('ok', tone === 'ok');
  el.classList.toggle('warn', tone === 'warn');
  el.hidden = false;
}
function hideBanner() {
  const el = $('banner');
  if (el) el.hidden = true;
}

function applyScan(res) {
  if (!res || !Array.isArray(res.items)) return;
  state.scan = res;
  desktop.paintTrend();
  // Keep selections that still exist; new findings start UNCHECKED by design.
  const ids = new Set(res.items.filter(i=>!i.partial).map((i) => i.id));
  for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);
  renderAll();
}

function confirmDialog({ title, bodyHtml, yesLabel, danger = true }) {
  return new Promise((resolve) => {
    $('cTitle').textContent = title;
    $('cBody').innerHTML = bodyHtml;
    $('cYes').textContent = yesLabel || t('btn.confirmClean');
    $('cYes').className = `btn ${danger ? 'danger' : ''}`;
    $('confirm').hidden = false;
    const done = (v) => {
      $('confirm').hidden = true;
      $('cYes').onclick = null;
      $('cNo').onclick = null;
      resolve(v);
    };
    $('cNo').focus();
    $('cYes').onclick = () => done(true);
    $('cNo').onclick = () => done(false);
  });
}

function scanProof(){
  return {when:state.scan.when,revision:state.scan.revision||0,retention:state.settings.dockerRetention};
}

async function measureItem(button){
  const id=button.dataset.measure;
  const item=state.scan?.items.find(i=>i.id===id && i.partial);
  if(!item || state.busy) return;
  state.busy=true;
  hideBanner();
  syncSelectionUi();
  button.disabled=true;
  button.textContent=t('repair.wait');
  $('btnRescan').disabled=true;
  try{
    issues.mark('measure.start');
    const result=await window.dw.detailScan(id,scanProof());
    if(result.scan){
      issues.mark('measure.done');
      applyScan(result.scan);
      showBanner(t('repair.measured',{name:itemName(item)}),'ok');
    }else{
      showBanner(itemName(item)+' · '+t('repair.'+result.reason),'warn',
        {operation:'measure',reason:result.reason,ids:[id]});
    }
  }catch{
    showBanner(t('repair.unavailable'),'error',{operation:'measure',reason:'failed',ids:[id]});
  }finally{
    state.busy=false;
    $('btnRescan').disabled=aiView.running();
    renderList();
    const row=$('list').querySelector('[data-id="'+CSS.escape(id)+'"]');
    (row?.querySelector('[data-measure]')||row)?.focus({preventScroll:true});
  }
}

async function startClean() {
  if (state.busy) return;
  const chosen = visibleItems().filter((i) => state.selected.has(i.id));
  if (!chosen.length) return;

  const vhdx = chosen.filter((i) => i.id.startsWith('vhdx:'));
  const dangerous = chosen.filter((i) => i.risk === 'danger');
  const needsAdmin = chosen.filter((i) => i.needsAdmin);
  const proof=scanProof();
  const cache=chosen.some(i=>i.id==='docker.buildcache');
  const mixed=vhdx.length>0 && chosen.length>vhdx.length;
  if (mixed || chosen.some(i=>i.partial)){
    showBanner(t(mixed?'review.separate':'review.partial'));
    return;
  }
  let warn = '';
  if(chosen.some(i=>i.fileReview)) warn+=`<p>${esc(t('repair.scoped'))}</p>`;
  if (cache) warn+=`<div class="review-policy"><b>${esc(t('devtools.'+proof.retention))}</b><br>${esc(t('review.policy'))}</div>`;
  if (dangerous.length) {
    warn += `<div class="c-warn"><b>${esc(t('dlg.irreversible'))}</b><ul>${dangerous
      .map((d) => `<li>${esc(itemName(d))} — ${esc(itemDetail(d))}</li>`)
      .join('')}</ul></div>`;
  }
  if (vhdx.length) {
    let risky = [];
    try { risky = await window.dw.restartRisk(); } catch { /* ignore */ }
    warn +=
      `<div class="c-warn"><b>${esc(t('dlg.compactWarn'))}</b><br>${esc(t('dlg.compactBody'))}` +
      (risky.length
        ? `<br><br>${t('dlg.noRestart')}<br>${esc(risky.join(', '))}`
        : `<br><br>${esc(t('dlg.allRestart'))}`) +
      `</div>`;
  }

  const ok = await confirmDialog({
    title: cache&&chosen.length===1?t('review.docker'):t('review.title',{n:chosen.length}),
    bodyHtml:`<div class="review-rows">${chosen.map(c=>`<div><b>${esc(itemName(c))}</b><strong>${esc(t('review.max',{size:bytes(c.size)}))}</strong>
      <small>${esc(c.path||itemDetail(c))}</small></div>`).join('')}</div>`+
      (!vhdx.length?`<p>${esc(t('review.permanent'))} ${chosen.some(c=>c.group==='dev')?esc(t('review.rebuild')):''}</p>`:'')+
      (needsAdmin.length ? `<br>${esc(t('dlg.adminNote'))}` : '') +
      warn,
    yesLabel: t('btn.startClean'),
    danger: dangerous.length > 0 || vhdx.length > 0,
  });
  if (!ok) {
    requestAnimationFrame(()=>($('list').querySelector('[data-id="'+CSS.escape(lastRow||chosen[0].id)+'"]')||$('btnClean')).focus());
    return;
  }
  state.busy = true;
  syncSelectionUi();
  hideBanner();
  showProgress(t('dlg.cleaning'));
  const selected=chosen.map(i=>i.id);
  const operation=vhdx.length?'compact':'cleanup';
  issues.mark(operation+'.confirm');
  const info={operation,selected:selected.length,changed:0,locked:0,skippedItems:0,failed:0};
  const retry=new Set();
  function describeSkipped(rows){
    for(const {id,reason} of rows||[]){
      const item=chosen.find(c=>c.id===id);
      if(!item) continue;
      logLine(t('repair.skipped',{name:itemName(item),why:t('repair.'+reason)}));
      retry.add(id);
      info.skippedItems++;
      info.reason??=reason;
    }
  }
  function stopped(result){
    $('pTitle').textContent=t('repair.none');
    if(result.skipped?.length) describeSkipped(result.skipped);
    else logLine(t('repair.'+result.reason));
    issues.result({...info,reason:result.reason,ids:retry.size?[...retry]:selected},selected);
  }

  try {
    const plain = chosen.filter((i) => !i.id.startsWith('vhdx:'));
    let freed=0,okCount=0,fail=0,skip=0,deltas=[];
    if (plain.length) {
      const r = await window.dw.clean(plain.map((i) => i.id),proof);
      if(r.stale) return stopped(r);
      describeSkipped(r.skipped);
      skip+=info.skippedItems;
      if(r.refreshFailed) info.reason='refresh';
      deltas=r.deltas||[];
      freed += r.freed;
      for (const x of r.results) {
        if(x.skippedOnly) skip++;
        else if(x.ok) okCount++; else fail++;
        if(!x.ok || x.noteVars?.skipped){
          if(x.id==='elevated') needsAdmin.forEach(c=>retry.add(c.id));
          else retry.add(x.id);
        }
        // Results carry ids and keys, so they render in the current language.
        const name = itemName(chosen.find((c) => c.id === x.id) || { nameKey: null, id: x.id });
        const note = x.noteKey ? t(x.noteKey, x.noteVars) : x.note || '';
        if(x.noteVars?.skipped){
          const {changed=0,locked=x.noteVars.skipped}=x.noteVars;
          info.changed+=changed;
          info.locked+=locked;
          logLine(t('repair.keep',{name,changed,locked}));
        }
        if(x.skippedOnly) continue;
        logLine(
          x.ok
            ? `✓ ${t('log.freed', { name, size: bytes(x.freed) })}`
            : `✗ ${t('log.failed', { name, note })}`
        );
      }
      if (r.scan) applyScan(r.scan);
    }

    if (vhdx.length) {
      logLine('');
      logLine(t('log.compactStart'));
      // Compaction gives no percentage — Optimize-VHD reports nothing until it
      // finishes — so show a sweeping bar rather than a number we would have
      // to invent.
      $('pFill').style.width = '100%';
      $('pBar').classList.add('bar-indet');
      const r = await window.dw.compact(vhdx.map((i) => i.id),proof);
      if(r.stale) return stopped(r);
      deltas=r.deltas||[];
      $('pBar').classList.remove('bar-indet');
      if (r.ok) {
        freed += r.freed;
        for (const x of r.results) {
          if (x.error) fail++; else okCount++;
          const saved = Number(x.saved) || 0;
          logLine(
            x.error
              ? `✗ ${t('log.failed', { name: x.path, note: x.error })}`
              : `✓ ${t('log.compactOk', { path: x.path, size: bytes(saved), engine: x.engine })}`
          );
        }
        if (r.scan) applyScan(r.scan);
      } else {
        fail+=vhdx.length;
        logLine(`✗ ${t('log.compactFail', { error: r.errorKey ? t(r.errorKey) : r.error })}`);
      }
    }

    setProgress(1);
    const skippedFiles=info.changed+info.locked;
    $('pTitle').textContent=skippedFiles && !fail && !skip?
      t('repair.summary',{n:okCount,files:skippedFiles}):t('review.result',{ok:okCount,skip,fail});
    logLine(t('review.processed',{size:bytes(freed)}));
    logLine(t('review.net')+' · '+(deltas.map(d=>d.drive+' '+desktop.signed(d.delta)).join(' / ')||t('home.partial')));
    if(skippedFiles && (fail || skip)) logLine(t('repair.skipCount',{n:skippedFiles}));
    if(info.reason==='refresh') logLine(t('repair.refresh'));
    if(fail || skip || retry.size || info.reason){
      if(operation==='compact' && fail) selected.forEach(id=>retry.add(id));
      const ids=[...retry];
      issues.result({...info,reason:info.reason||(fail?'failed':info.locked?'locked':'changed'),
        failed:fail,skippedItems:skip,ids:ids.length?ids:selected},ids);
    }else issues.mark(operation+'.done');
    state.selected.clear();
    loadCleanHistory();
  } catch (e) {
    logLine(`✗ ${t('log.error', { msg: e.message })}`);
    $('pTitle').textContent = t('dlg.incomplete');
    issues.result({...info,reason:'unexpected',code:issues.category(e),ids:selected},selected);
  } finally {
    state.busy = false;
    $('pClose').hidden = false;
    // Clear the live line. It is the one element that says "still working",
    // and leaving it up after the run finishes makes a completed job look
    // hung -- the spinner keeps turning next to a stale "press Yes in the UAC
    // window" while the title already reads Done.
    setLive('', null);
    $('pBar').classList.remove('bar-indet');
    $('pFill').style.width = '100%';
    renderAll();
    $('pClose').focus();
  }
}

// ----------------------------------------------------------------- progress --

function showProgress(title) {
  $('cleanDial').hidden = true;
  $('pResult').hidden = true;
  $('pTitle').textContent = title;
  $('pLog').textContent = '';
  $('pClose').hidden = true;
  $('pReport').hidden=true;
  $('pRetry').hidden=true;
  $('overlay').hidden = false;
  setProgress(0);
  setLive('', null);
}

/** The one line that answers "is it still working?". Updated in place, with a
 *  clock, because during compaction a single step can own the screen for four
 *  minutes and a static message is indistinguishable from a freeze. */
function setLive(text, elapsed) {
  const box = $('pLive');
  if (!box) return;
  if (!text) {
    box.hidden = true;
    // Drop the "needs you" styling too, or the next run opens amber.
    box.classList.remove('p-live-act');
    return;
  }
  box.hidden = false;
  $('pLiveText').textContent = text;
  const clock = $('pLiveTime');
  if (elapsed == null) {
    clock.textContent = '';
  } else {
    const m = Math.floor(elapsed / 60);
    const s = elapsed % 60;
    clock.textContent = m ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
  }
}
function setProgress(f) { $('pFill').style.width = `${Math.round(f * 100)}%`; }
function logLine(s) {
  const el = $('pLog');
  el.textContent += (el.textContent ? '\n' : '') + s;
  el.scrollTop = el.scrollHeight;
}
$('pClose').addEventListener('click', () => { $('overlay').hidden = true; });

window.dw.onProgress((p) => {
  // A tick refreshes the live status line in place; a log appends. Ticking
  // into the log would bury the actual events under a wall of timestamps.
  if (p.phase === 'compact-tick') {
    setLive(p.key ? t(p.key, p.vars) : '', p.elapsed);
    // Switch between a measured bar and a sweep depending on whether the
    // engine is actually reporting a percentage right now.
    const bar = $('pBar');
    if (typeof p.pct === 'number' && p.pct >= 0) {
      bar.classList.remove('bar-indet');
      $('pFill').style.width = `${Math.min(100, p.pct)}%`;
    } else if (!bar.classList.contains('bar-indet')) {
      bar.classList.add('bar-indet');
      $('pFill').style.width = '100%';
    }
    return;
  }

  // Progress arrives as keys plus an item id so it reads in the current
  // language even if the user switches mid-run.
  if(p.phase==='files'){
    const item=state.scan?.items.find(i=>i.id===p.id);
    if(item) setLive(t('repair.files',{name:itemName(item),n:p.n,total:p.count}),null);
  } else if (p.key) {
    logLine(t(p.key, p.vars));
    setLive(t(p.key, p.vars), p.elapsed);
    // The UAC prompt is the only message that needs the user to DO something,
    // and it can open behind other windows. Mark it so it does not read as
    // one more passive status line.
    $('pLive')?.classList.toggle('p-live-act', p.key === 'clean.uacPrompt');
  } else if (p.phase === 'item' && p.id) {
    const item = (state.scan?.items || []).find((i) => i.id === p.id);
    logLine(t('progress.processing', { name: item ? itemName(item) : p.id }));
  } else if (p.message) {
    logLine(p.message);
  }
  if (p.total) setProgress(p.done / p.total);
});
window.dw.onScanUpdate((res) => { if (!state.busy) applyScan(res); });
window.dw.onNavigate((p) => {
  if (p.action === 'open') selectView('overview');
  if (p.action === 'history') selectView('history');
  if (p.action === 'rescan') { selectView('overview'); $('btnRescan').click(); }
  if (p.action === 'ai') selectView('ai');
  if (p.action === 'quick-clean') {
    selectView('overview');
    desktop.expand(true);
    $('reviewList').scrollIntoView();
    state.selected.clear();
    for (const i of state.scan?.items || []) if (i.risk === 'safe' && !i.needsAdmin && !i.partial && i.group!=='vhdx') state.selected.add(i.id);
    renderList();
  }
});

// ----------------------------------------------------------------- settings --

async function loadSettings() {
  const s = await window.dw.getSettings();
  state.settings = s;
  state.lang = s.resolvedLang || 'en';

  const sel = $('setLang');
  if (sel && !sel.options.length) {
    // "System default" first, then each shipped catalogue.
    const opts = [{ code: 'system', label: t('set.lang.system') }, ...(s.languages || [])];
    sel.innerHTML = opts
      .map((o) => `<option value="${o.code}">${esc(o.label)}</option>`)
      .join('');
  }
  if (sel) sel.value = s.language || 'system';
  const th = $('setTheme');
  if (th) th.value = s.theme || 'system';
  applyTheme(s.resolvedTheme || 'dark');

  $('setMotion').checked = !!s.reduceMotion;
  document.documentElement.dataset.motion = s.reduceMotion ? 'reduce' : 'auto';
  $('setAuto').checked = s.autoLaunch;
  $('setMin').checked = s.startMinimized;
  $('setNotif').checked = s.notificationsEnabled;
  $('setInterval').value = s.sampleMinutes;
  $('setCache').value = s.notifyBuildCacheGB;
  $('setFree').value = s.notifyFreePercent;
  $('setGrowth').value = s.notifyGrowthGB;
  $('setWatchAI').checked = s.watchAI;

  $('setUpdates').checked = s.checkUpdates !== false;

  applyStaticI18n();
  // The "system default" label is itself translated, so refresh it in place.
  if (sel && sel.options.length) sel.options[0].textContent = t('set.lang.system');

  // Task Scheduler can be slow on first launch. Only its control needs
  // to wait for the OS. Apply the locale before exposing the settings view.
  const schedule = $('setSched');
  schedule.disabled = true;
  window.dw.getSchedule()
    .then(s => { schedule.checked = !!s.enabled; })
    .catch(() => { /* leave the default unchecked */ })
    .finally(() => { schedule.disabled = false; });

  loadCleanHistory();
  window.dw.updateStatus().then((u) => { if (u) paintUpdate(u); }).catch(() => {});
}

// ------------------------------------------------------------- clean log --

const SOURCE_KEY = {
  ai: 'hist.src.ai', manual: 'hist.src.manual', auto: 'hist.src.auto', compact: 'hist.src.compact',
  analyze: 'hist.src.analyze', projects: 'hist.src.projects',
};

async function pendingSpace(){
  const [bin,held]=await Promise.all([window.dw.pendingBin().catch(()=>null),window.dw.appRecovery().catch(()=>null)]);
  const amount=held?.records?.filter(x=>x.status==='held').reduce((a,x)=>a+x.size,0);
  const fmt=v=>v==null?'—':bytes(v);
  $('pendingSpace').innerHTML=`<button data-goto="windows">${esc(t('review.bin',{size:fmt(bin)}))} ›</button>
    <button id="heldSpace">${esc(t('review.held',{size:fmt(amount)}))} ›</button><small>${esc(t('review.explain'))}</small>`;
  $('heldSpace').onclick=async()=>{await appsView.index();selectView('apps');document.querySelector('[data-app-tab="recovery"]').click();};
  $('pendingSpace').hidden=false;
}
async function loadCleanHistory() {
  if (state.view==='history') pendingSpace();
  let h;
  try {
    h = await window.dw.cleanHistory();
  } catch {
    return;
  }
  const box = $('cleanLog');
  $('emptyHistory').hidden = !!h?.runs;
  if (!h || !h.runs) {
    box.hidden = true;
    $('histSum').textContent = t('summary.empty');
    $('histList').replaceChildren();
    return;
  }
  box.hidden = false;
  $('histTotal').textContent = t('hist.total', { size: bytes(h.total), n: h.runs });
  $('histSum').textContent = t('hist.sum30', { size: bytes(h.freed30), n: h.runs30 });
  $('histList').innerHTML = h.last
    .map((c) => {
      const when = new Date(c.at).toLocaleString(state.lang, { dateStyle: 'medium', timeStyle: 'short' });
      return `<div class="cleanlog-row">
        <span class="cleanlog-when">${esc(when)}</span>
        <span class="cleanlog-src">${esc(t(SOURCE_KEY[c.source] || 'hist.src.manual'))}${c.items ? ` · ${esc(t('hist.items', { n: c.items }))}` : ''}</span>
        <span class="cleanlog-size mono">${esc(c.pending?t('review.pending',{size:bytes(c.pending)}):bytes(c.freed))}</span>
        <small>${esc(c.schema!==2?t('review.old'):c.pending?t('review.trash'):t('review.result',{ok:Math.max(0,c.items-(c.failed||0)),skip:c.skipped||0,fail:c.failed||0}))}
        ${c.skippedFiles?' · '+esc(t('repair.skipCount',{n:c.skippedFiles})):''}
        ${c.deltas?.length?' · '+esc(t('review.net'))+' '+c.deltas.map(d=>esc(d.drive)+' '+desktop.signed(d.delta)).join(' / '):''}</small>
      </div>`;
    })
    .join('');
}

// --------------------------------------------------------------- updates --

function paintUpdate(u) {
  const active=['downloading','waiting','verifying','restarting'].includes(u.phase);
  const vars={v:u.current,latest:u.latest};
  let message=t(u.error?'set.version.err':u.newer?'set.version.newer':
    u.phase==='idle'?'update.idle':'set.version.latest',vars);
  if (active || u.phase==='failed') message=t('update.'+u.phase,{v:u.latest,n:u.percent});
  $('setVersionText').textContent=message;
  $('btnCheckUpdate').disabled=active;
  $('updateBar').hidden=!u.newer;
  $('updateMessage').textContent=message;
  $('updateProgress').hidden=!active;
  $('updateProgress').value=u.percent || 0;
  $('updatePill').hidden=!u.newer;
  $('updatePill').textContent=active?message:t('update.pill',{v:u.latest})+
    (u.canInstall?' · '+t('update.action'):'');
  $('updatePill').onclick=()=>{
    if (u.canInstall && !active) $('updateNow').click();
    else $('updateBar').scrollIntoView({block:'start'});
  };
  $('releaseNotes').onclick=()=>window.dw.openUrl(u.url);
  $('updateNow').hidden=!u.canInstall || active;
  $('updateNow').textContent=t(u.phase==='failed'?'update.retry':'update.action');
  $('updateNow').onclick=async ()=>{
    $('updateNow').disabled=true;
    try { paintUpdate(await window.dw.installUpdate(u.latest)); }
    catch { paintUpdate({...u,phase:'failed'}); }
    finally { $('updateNow').disabled=false; }
  };
}

$('btnCheckUpdate').addEventListener('click', async () => {
  $('btnCheckUpdate').disabled = true;
  $('setVersionText').textContent = t('set.version.checking');
  try { paintUpdate(await window.dw.checkUpdate()); }
  catch {
    $('btnCheckUpdate').disabled=false;
    $('setVersionText').textContent=t('set.version.err',{v:'—'});
  }
});
window.dw.onUpdateAvailable?.(paintUpdate);

const bindToggle = (id, key) =>
  $(id).addEventListener('change', (e) => window.dw.setSettings({ [key]: e.target.checked }));
const bindNum = (id, key) =>
  $(id).addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v)) window.dw.setSettings({ [key]: v });
  });

/** Put the theme on the document root. Every colour in the app resolves from
 *  the token block keyed off this attribute, so this one line repaints the
 *  whole window — except canvas-drawn things, which are redrawn below. */
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
  // The sunburst bakes its stroke colour into each <path> at draw time, so a
  // CSS variable change alone leaves the old gaps behind. Redraw it.
  window.DWAnalyze?.repaint?.();
  window.DWAnalyze?.paintTrend?.();
}

$('setTheme')?.addEventListener('change', async (e) => {
  const s = await window.dw.setSettings({ theme: e.target.value });
  state.settings = s;
  applyTheme(s.resolvedTheme || 'dark');
});

// Only arrives while the setting is 'system'.
window.dw.onThemeChanged?.((theme) => applyTheme(theme));

$('setLang').addEventListener('change', async (e) => {
  const s = await window.dw.setSettings({ language: e.target.value });
  state.settings = s;
  state.lang = s.resolvedLang || 'en';
  // Everything repaints from cached scan data — no rescan needed, because the
  // scanner hands us keys rather than finished strings.
  applyStaticI18n();
  $('setLang').options[0].textContent = t('set.lang.system');
  $('btnRescan').textContent = t('btn.rescan');
  renderAll();
  // The trend chart draws its own label from history and is not part of
  // renderAll(), so it would otherwise keep the previous language's text.
  window.DWAnalyze?.paintTrend();
  desktop.refreshGrowth();
  window.DWAnalyze?.repaint();
  loadCleanHistory();
  window.dw.updateStatus().then((u) => { if (u) paintUpdate(u); }).catch(() => {});
});

bindToggle('setAuto', 'autoLaunch');
bindToggle('setMin', 'startMinimized');
bindToggle('setNotif', 'notificationsEnabled');
bindToggle('setUpdates', 'checkUpdates');
bindNum('setInterval', 'sampleMinutes');
bindNum('setCache', 'notifyBuildCacheGB');
bindNum('setFree', 'notifyFreePercent');
bindToggle('setWatchAI', 'watchAI');
$('setGrowth').onchange = async e => {
  const field = e.target;
  if (field.value && field.validity.valid) {
    state.settings = await window.dw.setSettings({ notifyGrowthGB: field.valueAsNumber });
    desktop.refreshGrowth();
  }
  field.value = state.settings.notifyGrowthGB;
};

// The weekly clean is a Windows scheduled task, not a setting we persist —
// the OS is the source of truth, so read it back rather than assuming.
$('setSched').addEventListener('change', async (e) => {
  const want = e.target.checked;
  const r = await window.dw.setSchedule(want);
  e.target.checked = r.enabled;
  if (!r.ok) showBanner(t('set.schedFail', { msg: r.detail || '' }));
});

// -------------------------------------------------------------------- boot --

(async () => {
  // Catalogues must arrive before the first paint, or the UI flashes raw keys.
  try {
    state.catalogues = await window.dw.getCatalogues();
  } catch {
    state.catalogues = {};
  }

  // The analyze view lives in its own file and borrows these rather than
  // keeping a second copy of the formatting and dialog logic.
  // setLive is exposed so the UI verifier can assert what a finished run
  // leaves on screen, which is where the "looks hung after it finished" bug
  // lived.
  issues.wire();
  window.DW = { t, bytes, esc, showBanner, hideBanner, confirmDialog, setLive, lang: () => state.lang };

  desktop.wire();
  developerView.wire();
  aiView.wire();
  await loadSettings();
  $('btnRescan').textContent = t('btn.rescan');
  $('kpiSub').textContent = t('head.hint.initial');
  syncSelectionUi();

  window.DWAnalyze?.wire();
  selectView('overview');
  aiView.scan();
  doScan();
})();
