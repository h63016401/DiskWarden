'use strict';
// Renderer. No Node access here — everything goes through window.dw.

const $ = (id) => document.getElementById(id);
const state = { scan: null, selected: new Set(), settings: null, busy: false, view: 'overview' };

function bytes(n) {
  const v = Number(n) || 0;
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let x = Math.abs(v);
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i += 1; }
  return `${x.toFixed(x >= 100 || i === 0 ? 0 : x >= 10 ? 1 : 2)} ${u[i]}`;
}

const RISK_LABEL = { safe: '安全', review: '檢閱', danger: '危險' };
const GROUP_LABEL = { docker: 'DOCKER', vhdx: '虛擬磁碟', windows: 'WINDOWS' };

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
    cards.push(`<div class="card hi"><div class="c-l">Docker 虛擬磁碟</div>
      <div class="c-v mono">${bytes(vhdxFile)}</div>
      <div class="c-s">可壓縮 ${bytes(vhdxSlack)}</div></div>`);
  }
  cards.push(`<div class="card"><div class="c-l">Docker 可回收</div>
    <div class="c-v mono">${bytes(dockerSum)}</div>
    <div class="c-s">${s.docker.available ? `${s.docker.stats.running} 個容器執行中` : 'Docker 未執行'}</div></div>`);
  cards.push(`<div class="card"><div class="c-l">Windows 垃圾</div>
    <div class="c-v mono">${bytes(winSum)}</div>
    <div class="c-s">暫存・快取・傾印</div></div>`);
  if (s.drive) {
    const pct = (s.drive.free / s.drive.total) * 100;
    let trendLine = `共 ${bytes(s.drive.total)}・剩 ${pct.toFixed(0)}%`;
    if (s.trend && Math.abs(s.trend.deltaBytes) > 100 * 1024 * 1024) {
      const d = s.trend.deltaBytes;
      const arrow = d < 0 ? '↓' : '↑';
      const cls = d < 0 ? 'down' : 'up';
      trendLine = `<span class="${cls}">${arrow} ${bytes(Math.abs(d))} / ${s.trend.days} 天</span>`;
    }
    cards.push(`<div class="card"><div class="c-l">${s.drive.letter} 可用空間</div>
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
      html += `<div class="group-h">${GROUP_LABEL[it.group] || it.group}</div>`;
    }
    const on = state.selected.has(it.id);
    const admin = it.needsAdmin ? '<span class="pill-admin">需提權</span>' : '';
    html += `
      <div class="row ${on ? 'sel' : ''}" data-id="${it.id}">
        <span class="chk-l"><span class="chk ${on ? 'on' : ''}"></span></span>
        <div><div class="r-name">${esc(it.name)}${admin}</div>
             <div class="r-det">${esc(it.detail || '')}</div></div>
        <div class="r-size mono ta-r">${bytes(it.size)}</div>
        <div class="ta-c"><span class="tag ${it.risk}">${RISK_LABEL[it.risk] || it.risk}</span></div>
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
    ? `清理選取的 ${bytes(total)}`
    : '清理選取項目';

  const bar = $('selbar');
  bar.hidden = items.length === 0;
  $('selText').textContent = `已選 ${chosen.length} / ${items.length} 項 · ${bytes(total)}`;

  const all = $('chkAll');
  all.classList.toggle('on', chosen.length > 0 && chosen.length === items.length);
  all.classList.toggle('part', chosen.length > 0 && chosen.length < items.length);
}

function renderHead() {
  const s = state.scan;
  if (!s) return;
  $('kpiTotal').textContent = bytes(s.totals.reclaimable);
  const when = new Date(s.when).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });
  $('kpiSub').textContent =
    `${s.items.length} 個項目・安全項目共 ${bytes(s.totals.safe)}・${when} 掃描`;

  if (s.drive) {
    const pct = (s.drive.free / s.drive.total) * 100;
    $('driveLetter').textContent = s.drive.letter;
    $('drivePct').textContent = `${pct.toFixed(0)}%`;
    $('driveFree').textContent = `可用 ${bytes(s.drive.free)} / ${bytes(s.drive.total)}`;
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
  const isSettings = v === 'settings';
  $('view-overview').classList.toggle('on', !isSettings);
  $('view-settings').classList.toggle('on', isSettings);
  if (!isSettings) renderList();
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
  $('btnRescan').textContent = '掃描中…';
  $('btnRescan').disabled = true;
  try {
    const res = await window.dw.scan();
    applyScan(res);
    hideBanner();
  } catch (e) {
    // A scan that throws used to leave an empty screen with no explanation.
    showBanner(`掃描失敗：${e.message || e}`);
  } finally {
    state.busy = false;
    $('btnRescan').textContent = '重新掃描';
    $('btnRescan').disabled = false;
    syncSelectionUi();
  }
}

function showBanner(msg) {
  const el = $('banner');
  if (!el) return;
  el.textContent = msg;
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

function confirmDialog({ title, bodyHtml, yesLabel = '確定清理', danger = true }) {
  return new Promise((resolve) => {
    $('cTitle').textContent = title;
    $('cBody').innerHTML = bodyHtml;
    $('cYes').textContent = yesLabel;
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
    warn += `<div class="c-warn"><b>無法復原的項目</b><ul>${dangerous
      .map((d) => `<li>${esc(d.name)} — ${esc(d.detail)}</li>`)
      .join('')}</ul></div>`;
  }
  if (vhdx.length) {
    let risky = [];
    try { risky = await window.dw.restartRisk(); } catch { /* ignore */ }
    warn += `<div class="c-warn"><b>壓縮虛擬磁碟需要短暫關閉 Docker 與 WSL</b><br>
      容器與資料不會被刪除，完成後會自動重新啟動 Docker。` +
      (risky.length
        ? `<br><br><b>注意：</b>以下容器沒有 restart policy，重啟後不會自動回來：<br>${esc(risky.join('、'))}`
        : '<br><br>所有執行中的容器都有 restart policy，會自動回來。') +
      `</div>`;
  }

  const ok = await confirmDialog({
    title: `即將清理 ${bytes(total)}`,
    bodyHtml:
      `將處理 <b>${chosen.length}</b> 個項目：<ul>${chosen
        .map((c) => `<li>${esc(c.name)} — <b>${bytes(c.size)}</b></li>`)
        .join('')}</ul>` +
      (needsAdmin.length ? '<br>部分項目需要系統管理員權限，過程中會跳出 UAC 視窗。' : '') +
      warn,
    yesLabel: '開始清理',
    danger: dangerous.length > 0 || vhdx.length > 0,
  });
  if (!ok) return;

  state.busy = true;
  syncSelectionUi();
  showProgress('清理中…');

  try {
    const plain = chosen.filter((i) => !i.id.startsWith('vhdx:'));
    let freed = 0;

    if (plain.length) {
      const r = await window.dw.clean(plain.map((i) => i.id));
      freed += r.freed;
      for (const x of r.results) {
        logLine(x.ok ? `✓ ${x.name} — 釋出 ${bytes(x.freed)}` : `✗ ${x.name} — ${x.note}`);
      }
      if (r.scan) applyScan(r.scan);
    }

    if (vhdx.length) {
      logLine('');
      logLine('開始壓縮虛擬磁碟，請在 UAC 視窗按「是」…');
      setProgress(0.5);
      const r = await window.dw.compact(vhdx.map((i) => i.id));
      if (r.ok) {
        freed += r.freed;
        for (const x of r.results) {
          const saved = Number(x.saved) || 0;
          logLine(
            x.error
              ? `✗ ${x.path} — ${x.error}`
              : `✓ ${x.path} — 釋出 ${bytes(saved)}（${x.engine}）`
          );
        }
        if (r.scan) applyScan(r.scan);
      } else {
        logLine(`✗ 壓縮失敗：${r.error}`);
      }
    }

    setProgress(1);
    $('pTitle').textContent = `完成 — 共釋出 ${bytes(freed)}`;
    state.selected.clear();
  } catch (e) {
    logLine(`✗ 發生錯誤：${e.message}`);
    $('pTitle').textContent = '清理未完成';
  } finally {
    state.busy = false;
    $('pClose').hidden = false;
    renderAll();
  }
}

// ----------------------------------------------------------------- progress --

function showProgress(title) {
  $('pTitle').textContent = title;
  $('pLog').textContent = '';
  $('pClose').hidden = true;
  setProgress(0);
  $('overlay').hidden = false;
}
function setProgress(f) { $('pFill').style.width = `${Math.round(f * 100)}%`; }
function logLine(s) {
  const el = $('pLog');
  el.textContent += (el.textContent ? '\n' : '') + s;
  el.scrollTop = el.scrollHeight;
}
$('pClose').addEventListener('click', () => { $('overlay').hidden = true; });

window.dw.onProgress((p) => {
  if (p.message) logLine(p.message);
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
  $('setAuto').checked = s.autoLaunch;
  $('setMin').checked = s.startMinimized;
  $('setNotif').checked = s.notificationsEnabled;
  $('setInterval').value = s.sampleMinutes;
  $('setCache').value = s.notifyBuildCacheGB;
  $('setFree').value = s.notifyFreePercent;
}

const bindToggle = (id, key) =>
  $(id).addEventListener('change', (e) => window.dw.setSettings({ [key]: e.target.checked }));
const bindNum = (id, key) =>
  $(id).addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v)) window.dw.setSettings({ [key]: v });
  });

bindToggle('setAuto', 'autoLaunch');
bindToggle('setMin', 'startMinimized');
bindToggle('setNotif', 'notificationsEnabled');
bindNum('setInterval', 'sampleMinutes');
bindNum('setCache', 'notifyBuildCacheGB');
bindNum('setFree', 'notifyFreePercent');

// -------------------------------------------------------------------- boot --

loadSettings();
doScan();
