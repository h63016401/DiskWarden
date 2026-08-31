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
}

function bytes(n) {
  const v = Number(n) || 0;
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let x = Math.abs(v);
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i += 1; }
  return `${x.toFixed(x >= 100 || i === 0 ? 0 : x >= 10 ? 1 : 2)} ${u[i]}`;
}

const RISK_KEY = { safe: 'risk.safe', review: 'risk.review', danger: 'risk.danger' };
const GROUP_KEY = { docker: 'group.docker', vhdx: 'group.vhdx', windows: 'group.windows' };

// ------------------------------------------------------------------ render --

function visibleItems() {
  const all = state.scan?.items || [];
  if (state.view === 'docker') return all.filter((i) => i.group === 'docker' || i.group === 'vhdx');
  if (state.view === 'windows') return all.filter((i) => i.group === 'windows');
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
  const winSum = s.items.filter((i) => i.group === 'windows').reduce((a, b) => a + b.size, 0);

  const cards = [];
  if (vhdxFile > 0) {
    cards.push(`<div class="card hi"><div class="c-l">${esc(t('card.vhdx'))}</div>
      <div class="c-v mono">${bytes(vhdxFile)}</div>
      <div class="c-s">${esc(t('card.vhdx.sub', { size: bytes(vhdxSlack) }))}</div></div>`);
  }
  cards.push(`<div class="card"><div class="c-l">${esc(t('card.docker'))}</div>
    <div class="c-v mono">${bytes(dockerSum)}</div>
    <div class="c-s">${esc(s.docker.available ? t('card.docker.running', { n: s.docker.stats.running }) : t('card.docker.off'))}</div></div>`);
  cards.push(`<div class="card"><div class="c-l">${esc(t('card.windows'))}</div>
    <div class="c-v mono">${bytes(winSum)}</div>
    <div class="c-s">${esc(t('card.windows.sub'))}</div></div>`);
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

function renderList() {
  const list = $('list');
  const items = visibleItems().slice().sort((a, b) => {
    if (a.group !== b.group) {
      const order = { docker: 0, vhdx: 1, windows: 2 };
      return order[a.group] - order[b.group];
    }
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
    const on = state.selected.has(it.id);
    const admin = it.needsAdmin ? `<span class="pill-admin">${esc(t('badge.admin'))}</span>` : '';
    html += `
      <div class="row ${on ? 'sel' : ''}" data-id="${it.id}">
        <span class="chk-l"><span class="chk ${on ? 'on' : ''}"></span></span>
        <div><div class="r-name">${esc(itemName(it))}${admin}</div>
             <div class="r-det">${esc(itemDetail(it))}</div></div>
        <div class="r-size mono ta-r">${bytes(it.size)}</div>
        <div class="ta-c"><span class="tag ${it.risk}">${esc(t(RISK_KEY[it.risk] || it.risk))}</span></div>
      </div>`;
  }
  list.innerHTML = html;
  syncSelectionUi();
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function syncSelectionUi() {
  const items = visibleItems();
  const chosen = items.filter((i) => state.selected.has(i.id));
  const total = chosen.reduce((a, b) => a + b.size, 0);

  $('btnClean').disabled = chosen.length === 0 || state.busy;
  $('btnClean').textContent = chosen.length
    ? t('btn.cleanAmount', { size: bytes(total) })
    : t('btn.clean');

  const bar = $('selbar');
  bar.hidden = items.length === 0;
  $('selText').textContent = t('sel.count', { sel: chosen.length, total: items.length, size: bytes(total) });

  const all = $('chkAll');
  all.classList.toggle('on', chosen.length > 0 && chosen.length === items.length);
  all.classList.toggle('part', chosen.length > 0 && chosen.length < items.length);
}

function renderHead() {
  const s = state.scan;
  if (!s) return;
  $('kpiTotal').textContent = bytes(s.totals.reclaimable);
  const when = new Date(s.when).toLocaleTimeString(state.lang, { hour: '2-digit', minute: '2-digit' });
  $('kpiSub').textContent = t('head.summary', {
    n: s.items.length, safe: bytes(s.totals.safe), time: when,
  });

  if (s.drive) {
    const pct = (s.drive.free / s.drive.total) * 100;
    $('driveLetter').textContent = s.drive.letter;
    $('drivePct').textContent = `${pct.toFixed(0)}%`;
    $('driveFree').textContent = `${bytes(s.drive.free)} / ${bytes(s.drive.total)}`;
    const fill = $('driveFill');
    fill.style.width = `${Math.max(2, 100 - pct)}%`;
    fill.className = pct < 7 ? 'crit' : pct < 15 ? 'warn' : '';
  }
}

function renderAll() {
  renderHead();
  renderCards();
  renderList();
}

// ------------------------------------------------------------------ events --

$('nav').addEventListener('click', (e) => {
  const b = e.target.closest('.nav-i');
  if (!b) return;
  document.querySelectorAll('.nav-i').forEach((n) => n.classList.toggle('on', n === b));
  const v = b.dataset.view;
  state.view = v;

  // overview/docker/windows are the same section with a different filter;
  // settings and analyze have sections of their own. Anything without a
  // matching section falls back to the overview list.
  const own = { settings: 'view-settings', analyze: 'view-analyze' };
  const target = own[v] || 'view-overview';
  document.querySelectorAll('.view').forEach((sec) => {
    sec.classList.toggle('on', sec.id === target);
  });

  if (target === 'view-overview') renderList();
});

$('list').addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (!row || state.busy) return;
  const id = row.dataset.id;
  if (state.selected.has(id)) state.selected.delete(id);
  else state.selected.add(id);
  renderList();
});

$('chkAll').addEventListener('click', () => {
  if (state.busy) return;
  const items = visibleItems();
  const allOn = items.every((i) => state.selected.has(i.id));
  for (const i of items) {
    if (allOn) state.selected.delete(i.id);
    else state.selected.add(i.id);
  }
  renderList();
});

$('btnSelSafe').addEventListener('click', () => {
  if (state.busy) return;
  state.selected.clear();
  for (const i of visibleItems()) if (i.risk === 'safe') state.selected.add(i.id);
  renderList();
});

$('btnSelNone').addEventListener('click', () => {
  if (state.busy) return;
  state.selected.clear();
  renderList();
});

$('btnRescan').addEventListener('click', () => doScan());
$('btnClean').addEventListener('click', () => startClean());
$('btnLogs').addEventListener('click', () => window.dw.openLogFolder());

// ------------------------------------------------------------------ actions --

async function doScan() {
  state.busy = true;
  $('btnRescan').textContent = t('btn.rescanning');
  $('btnRescan').disabled = true;
  try {
    const res = await window.dw.scan();
    applyScan(res);
    hideBanner();
  } catch (e) {
    // A scan that throws used to leave an empty screen with no explanation.
    showBanner(t('err.scanFailed', { msg: e.message || e }));
  } finally {
    state.busy = false;
    $('btnRescan').textContent = t('btn.rescan');
    $('btnRescan').disabled = false;
    syncSelectionUi();
  }
}

function showBanner(msg, tone = 'error') {
  const el = $('banner');
  if (!el) return;
  el.textContent = msg;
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
  // Keep selections that still exist; new findings start UNCHECKED by design.
  const ids = new Set(res.items.map((i) => i.id));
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
    $('cYes').onclick = () => done(true);
    $('cNo').onclick = () => done(false);
  });
}

async function startClean() {
  const chosen = (state.scan?.items || []).filter((i) => state.selected.has(i.id));
  if (!chosen.length) return;

  const vhdx = chosen.filter((i) => i.id.startsWith('vhdx:'));
  const dangerous = chosen.filter((i) => i.risk === 'danger');
  const needsAdmin = chosen.filter((i) => i.needsAdmin);
  const total = chosen.reduce((a, b) => a + b.size, 0);

  let warn = '';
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
    title: t('dlg.confirmTitle', { size: bytes(total) }),
    bodyHtml:
      t('dlg.willProcess', { n: chosen.length }) +
      `<ul>${chosen
        .map((c) => `<li>${esc(itemName(c))} — <b>${bytes(c.size)}</b></li>`)
        .join('')}</ul>` +
      (needsAdmin.length ? `<br>${esc(t('dlg.adminNote'))}` : '') +
      warn,
    yesLabel: t('btn.startClean'),
    danger: dangerous.length > 0 || vhdx.length > 0,
  });
  if (!ok) return;

  state.busy = true;
  syncSelectionUi();
  showProgress(t('dlg.cleaning'));

  try {
    const plain = chosen.filter((i) => !i.id.startsWith('vhdx:'));
    let freed = 0;

    if (plain.length) {
      const r = await window.dw.clean(plain.map((i) => i.id));
      freed += r.freed;
      for (const x of r.results) {
        // Results carry ids and keys, so they render in the current language.
        const name = itemName(chosen.find((c) => c.id === x.id) || { nameKey: null, id: x.id });
        const note = x.noteKey ? t(x.noteKey, x.noteVars) : x.note || '';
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
      const r = await window.dw.compact(vhdx.map((i) => i.id));
      $('pBar').classList.remove('bar-indet');
      if (r.ok) {
        freed += r.freed;
        for (const x of r.results) {
          const saved = Number(x.saved) || 0;
          logLine(
            x.error
              ? `✗ ${t('log.failed', { name: x.path, note: x.error })}`
              : `✓ ${t('log.compactOk', { path: x.path, size: bytes(saved), engine: x.engine })}`
          );
        }
        if (r.scan) applyScan(r.scan);
      } else {
        logLine(`✗ ${t('log.compactFail', { error: r.errorKey ? t(r.errorKey) : r.error })}`);
      }
    }

    setProgress(1);
    $('pTitle').textContent = t('dlg.doneFreed', { size: bytes(freed) });
    state.selected.clear();
  } catch (e) {
    logLine(`✗ ${t('log.error', { msg: e.message })}`);
    $('pTitle').textContent = t('dlg.incomplete');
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
  }
}

// ----------------------------------------------------------------- progress --

function showProgress(title) {
  $('pTitle').textContent = title;
  $('pLog').textContent = '';
  $('pClose').hidden = true;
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
  if (p.key) {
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
  if (p.action === 'quick-clean') {
    state.selected.clear();
    for (const i of state.scan?.items || []) if (i.risk === 'safe' && !i.needsAdmin) state.selected.add(i.id);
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

  $('setAuto').checked = s.autoLaunch;
  $('setMin').checked = s.startMinimized;
  $('setNotif').checked = s.notificationsEnabled;
  $('setInterval').value = s.sampleMinutes;
  $('setCache').value = s.notifyBuildCacheGB;
  $('setFree').value = s.notifyFreePercent;

  try {
    const sched = await window.dw.getSchedule();
    $('setSched').checked = !!sched.enabled;
  } catch { /* schtasks unavailable; leave unchecked */ }

  applyStaticI18n();
  // The "system default" label is itself translated, so refresh it in place.
  if (sel && sel.options.length) sel.options[0].textContent = t('set.lang.system');
}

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
  window.DWAnalyze?.repaint();
});

bindToggle('setAuto', 'autoLaunch');
bindToggle('setMin', 'startMinimized');
bindToggle('setNotif', 'notificationsEnabled');
bindNum('setInterval', 'sampleMinutes');
bindNum('setCache', 'notifyBuildCacheGB');
bindNum('setFree', 'notifyFreePercent');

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
  window.DW = { t, bytes, esc, showBanner, hideBanner, confirmDialog, setLive };

  await loadSettings();
  $('btnRescan').textContent = t('btn.rescan');
  $('kpiSub').textContent = t('head.hint.initial');
  syncSelectionUi();

  window.DWAnalyze?.wire();
  doScan().then(() => window.DWAnalyze?.paintTrend());
})();
