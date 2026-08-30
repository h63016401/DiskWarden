'use strict';
// Analyze view: sunburst, large files, duplicates, trend chart.
//
// Kept out of app.js because that file is already the whole cleaner UI; the
// two share only the helpers hung on window.DW by app.js.

(() => {
  const $ = (id) => document.getElementById(id);

  const A = {
    tree: null,        // root node of the last analysis
    focus: null,       // node currently at the centre of the chart
    trail: [],         // ancestors of focus, for the breadcrumb
    largest: [],
    dupes: [],
    lastStats: null,   // kept so a language switch can redraw the summary line
    picked: new Set(), // file paths ticked for the recycle bin
    running: false,
    tab: 'folders',
  };

  // app.js owns translation and byte formatting; borrow rather than duplicate.
  const t = (k, v) => window.DW.t(k, v);
  const bytes = (n) => window.DW.bytes(n);
  const esc = (s) => window.DW.esc(s);

  const baseName = (p) => {
    const s = String(p || '');
    const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
    return i === -1 ? s : s.slice(i + 1);
  };

  // Two copies of a duplicate share a long prefix and differ only at the tail,
  // so a CSS ellipsis (which trims the end) makes every row in a group look
  // identical. Trim the head instead and keep the part that identifies it.
  const tailPath = (p, keep = 52) => {
    const s = String(p || '');
    return s.length <= keep ? s : '…' + s.slice(-keep);
  };

  // ------------------------------------------------------------- chart --

  function paintChart() {
    const wrap = $('sunWrap');
    if (!A.focus) return;

    wrap.querySelector('.sun-svg')?.remove();
    const svg = window.Sunburst.renderSunburst(A.focus, {
      size: 344,
      rings: 3,
      fmt: bytes,
    });
    wrap.insertBefore(svg, $('sunCenter'));

    // Centre readout follows the pointer; falls back to the focused node.
    const resetCentre = () => {
      $('sunCName').textContent = A.focus.name;
      $('sunCSize').textContent = bytes(A.focus.size);
      $('sunCPct').textContent = A.focus.files ? t('an.filesN', { n: A.focus.files }) : '';
    };
    resetCentre();

    svg.addEventListener('mouseover', (e) => {
      const seg = e.target.closest('.sun-seg');
      if (!seg) return;
      wrap.classList.add('hovering');
      $('sunCName').textContent = seg.dataset.name;
      $('sunCSize').textContent = bytes(Number(seg.dataset.size));
      $('sunCPct').textContent = seg.dataset.pct + '%';
    });
    svg.addEventListener('mouseleave', () => {
      wrap.classList.remove('hovering');
      resetCentre();
    });
    svg.addEventListener('click', (e) => {
      const seg = e.target.closest('.sun-seg');
      if (!seg) return;
      const node = findNode(A.tree, seg.dataset.path);
      // Drilling into a leaf would show an empty ring — ignore the click so
      // the chart never goes blank under the pointer.
      if (node && node.children && node.children.length) focusNode(node);
    });

    paintCrumbs();
  }

  function findNode(node, path) {
    if (!node) return null;
    if (node.path === path) return node;
    for (const c of node.children || []) {
      const hit = findNode(c, path);
      if (hit) return hit;
    }
    return null;
  }

  function trailTo(node) {
    const out = [];
    const walk = (n, acc) => {
      if (!n) return false;
      const next = [...acc, n];
      if (n.path === node.path) {
        out.push(...next);
        return true;
      }
      return (n.children || []).some((c) => walk(c, next));
    };
    walk(A.tree, []);
    return out;
  }

  function focusNode(node) {
    A.focus = node;
    A.trail = trailTo(node);
    paintChart();
    paintFolders();
  }

  function paintCrumbs() {
    const box = $('anCrumbs');
    box.innerHTML = '';
    A.trail.forEach((n, i) => {
      if (i) {
        const sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.textContent = '›';
        box.appendChild(sep);
      }
      const b = document.createElement('button');
      b.className = 'crumb' + (i === A.trail.length - 1 ? ' here' : '');
      b.style.setProperty('--i', String(i));
      b.textContent = i === 0 ? n.name || n.path : n.name;
      b.title = n.path;
      b.addEventListener('click', () => focusNode(n));
      box.appendChild(b);
    });
  }

  // ------------------------------------------------------------- lists --

  function paintFolders() {
    const list = $('anFolders');
    const kids = (A.focus?.children || []).slice(0, 60);
    if (!kids.length) {
      list.innerHTML = `<div class="empty">${esc(t('an.noSub'))}</div>`;
      return;
    }
    const max = kids[0].size || 1;
    list.innerHTML = kids
      .map((c, i) => {
        const pct = ((c.size / (A.focus.size || 1)) * 100).toFixed(1);
        return `<div class="an-row an-share stagger" style="--i:${Math.min(i, 14)};--w:${(c.size / max) * 100}%" data-path="${esc(c.path)}">
          <span class="an-dot" style="background:${window.Sunburst.segColor(0, i, false)}"></span>
          <div><div class="an-row-name">${esc(c.name)}</div>
               <div class="an-row-sub">${pct}% · ${t('an.filesN', { n: c.files })}</div></div>
          <span class="an-row-size">${bytes(c.size)}</span>
        </div>`;
      })
      .join('');

    list.querySelectorAll('.an-row').forEach((row) => {
      row.addEventListener('click', () => {
        const n = findNode(A.tree, row.dataset.path);
        if (n && n.children && n.children.length) focusNode(n);
      });
    });
  }

  function paintFiles() {
    const list = $('anFiles');
    if (!A.largest.length) {
      list.innerHTML = `<div class="empty">${esc(t('an.noFiles'))}</div>`;
      return;
    }
    const max = A.largest[0].size || 1;
    list.innerHTML = A.largest
      .slice(0, 100)
      .map((f, i) => {
        const on = A.picked.has(f.path);
        return `<div class="an-row an-share stagger" style="--i:${Math.min(i, 14)};--w:${(f.size / max) * 100}%" data-path="${esc(f.path)}" title="${esc(f.path)}">
          <span class="chk ${on ? 'on' : ''}"></span>
          <div><div class="an-row-name">${esc(baseName(f.path))}</div>
               <div class="an-row-sub">${esc(tailPath(f.path, 46))}</div></div>
          <span class="an-row-size">${bytes(f.size)}</span>
        </div>`;
      })
      .join('');

    list.querySelectorAll('.an-row').forEach((row) => {
      row.addEventListener('click', () => {
        const p = row.dataset.path;
        if (A.picked.has(p)) A.picked.delete(p);
        else A.picked.add(p);
        row.querySelector('.chk').classList.toggle('on', A.picked.has(p));
        syncPicked();
      });
    });
  }

  function paintDupes() {
    const list = $('anDupes');
    if (!A.dupes.length) {
      list.innerHTML = `<div class="empty">${esc(t('an.noDupes'))}</div>`;
      return;
    }
    list.innerHTML = A.dupes
      .slice(0, 80)
      .map((g, gi) => {
        // The first copy is never offered for deletion — a "duplicate group"
        // with every copy ticked is how someone loses the only copy.
        const files = g.paths
          .map((p, i) => {
            const on = A.picked.has(p);
            return i === 0
              ? `<div class="an-dup-file" title="${esc(p)}"><span class="an-dup-keep">${esc(t('an.keep'))}</span><span class="an-dup-path">${esc(tailPath(p))}</span></div>`
              : `<div class="an-dup-file" data-path="${esc(p)}" title="${esc(p)}"><span class="chk ${on ? 'on' : ''}"></span><span class="an-dup-path">${esc(tailPath(p))}</span></div>`;
          })
          .join('');
        return `<div class="an-dup-group stagger" style="--i:${Math.min(gi, 14)}">
          <div class="an-dup-title"><b>${esc(baseName(g.paths[0]))}</b>
            <span class="an-row-size">${bytes(g.size)} × ${g.paths.length}</span></div>
          ${files}</div>`;
      })
      .join('');

    list.querySelectorAll('.an-dup-file[data-path]').forEach((row) => {
      row.addEventListener('click', () => {
        const p = row.dataset.path;
        if (A.picked.has(p)) A.picked.delete(p);
        else A.picked.add(p);
        row.querySelector('.chk').classList.toggle('on', A.picked.has(p));
        syncPicked();
      });
    });
  }

  function syncPicked() {
    const n = A.picked.size;
    $('anSelbar').hidden = n === 0;
    if (!n) return;
    const known = new Map();
    A.largest.forEach((f) => known.set(f.path, f.size));
    A.dupes.forEach((g) => g.paths.forEach((p) => known.set(p, g.size)));
    let total = 0;
    A.picked.forEach((p) => { total += known.get(p) || 0; });
    $('anSelText').textContent = t('an.picked', { n, size: bytes(total) });
  }

  // -------------------------------------------------------------- scan --

  function setRunning(on) {
    A.running = on;
    $('anLive').hidden = !on;
    $('btnAnCancel').hidden = !on;
    $('btnPickFolder').disabled = on;
    $('btnScanDrive').disabled = on;
  }

  async function runScan(root) {
    if (!root) return;
    A.picked.clear();
    syncPicked();
    setRunning(true);
    $('anEmpty').hidden = true;
    $('anLiveText').textContent = t('an.starting');
    $('anLivePath').textContent = root;

    const res = await window.dw.analyzeStart(root, 4);
    setRunning(false);

    if (!res.ok) {
      if (!res.cancelled) window.DW.showBanner(t('an.failed', { msg: res.errorText || '' }));
      if (!A.tree) $('anEmpty').hidden = false;
      return;
    }

    A.tree = res.root;
    A.largest = res.largest || [];
    A.dupes = [];
    A.lastStats = res.stats;
    $('anDupStat').textContent = t('an.dupCandidates', { n: res.dupCandidates || 0 });
    $('anGrid').hidden = false;
    $('anTotal').textContent = bytes(res.stats.bytes);
    $('anSub').textContent = t('an.summary', {
      files: res.stats.files.toLocaleString(),
      dirs: res.stats.dirs.toLocaleString(),
      s: (res.stats.ms / 1000).toFixed(1),
    });

    focusNode(A.tree);
    paintFiles();
    paintDupes();
  }

  // ------------------------------------------------------------- trend --

  async function paintTrend() {
    let series;
    try {
      series = await window.dw.historySeries();
    } catch {
      return;
    }
    const pts = series?.points || [];
    if (pts.length < 3) return;

    const W = 600;
    const H = 90;
    const xs = pts.map((p) => p.at);
    const ys = pts.map((p) => p.free);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    // A flat line at the very top reads as "no data"; pad so movement shows.
    const span = Math.max(1, y1 - y0);
    const px = (v) => ((v - x0) / Math.max(1, x1 - x0)) * W;
    const py = (v) => H - 8 - ((v - y0) / span) * (H - 20);

    const line = pts.map((p, i) => `${i ? 'L' : 'M'} ${px(p.at).toFixed(1)} ${py(p.free).toFixed(1)}`).join(' ');
    const area = `${line} L ${W} ${H} L 0 ${H} Z`;

    $('trendSvg').innerHTML =
      `<defs><linearGradient id="trendGrad" x1="0" y1="0" x2="0" y2="1">
         <stop offset="0%" stop-color="var(--accent)" stop-opacity=".22"/>
         <stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/>
       </linearGradient></defs>
       <path class="trend-area" d="${area}"/>
       <path class="trend-line" d="${line}"/>
       <circle class="trend-dot" cx="${px(pts[pts.length - 1].at).toFixed(1)}" cy="${py(pts[pts.length - 1].free).toFixed(1)}" r="2.6"/>`;

    const days = Math.max(1, Math.round((x1 - x0) / 86400000));
    $('trendStat').textContent = t('trend.range', {
      days,
      lo: bytes(y0),
      hi: bytes(y1),
    });
    $('trendBox').hidden = false;
  }

  // -------------------------------------------------------------- wire --

  function wire() {
    $('btnPickFolder').addEventListener('click', async () => {
      const p = await window.dw.pickFolder();
      if (p) runScan(p);
    });

    $('btnScanDrive').addEventListener('click', async () => {
      const drives = await window.dw.analyzeDrives();
      runScan(drives[0] || 'C:\\');
    });

    $('btnAnCancel').addEventListener('click', () => window.dw.analyzeCancel());

    $('btnFindDupes').addEventListener('click', async () => {
      $('btnFindDupes').disabled = true;
      $('anDupStat').textContent = t('an.hashing');
      const r = await window.dw.findDuplicates();
      $('btnFindDupes').disabled = false;
      if (!r.ok) {
        $('anDupStat').textContent = t('an.needScan');
        return;
      }
      A.dupes = r.groups || [];
      $('anDupStat').textContent = t('an.dupFound', {
        n: A.dupes.length,
        size: bytes(r.wasted || 0),
      });
      paintDupes();
    });

    $('btnAnSelNone').addEventListener('click', () => {
      A.picked.clear();
      document.querySelectorAll('#view-analyze .chk.on').forEach((c) => c.classList.remove('on'));
      syncPicked();
    });

    $('btnAnTrash').addEventListener('click', async () => {
      const paths = [...A.picked];
      if (!paths.length) return;
      const ok = await window.DW.confirmDialog({
        title: t('an.trashTitle', { n: paths.length }),
        bodyHtml:
          `${esc(t('an.trashBody'))}<ul>${paths
            .slice(0, 12)
            .map((p) => `<li>${esc(p)}</li>`)
            .join('')}${paths.length > 12 ? `<li>… ${paths.length - 12}</li>` : ''}</ul>`,
        yesLabel: t('an.trash'),
        danger: true,
      });
      if (!ok) return;

      const r = await window.dw.trashFiles(paths);
      const failed = r.results.filter((x) => !x.ok).length;
      window.DW.showBanner(
        failed
          ? t('an.trashPartial', { n: r.results.length - failed, size: bytes(r.freed), failed })
          : t('an.trashDone', { n: r.results.length, size: bytes(r.freed) }),
        failed ? 'warn' : 'ok'
      );
      A.picked.clear();
      syncPicked();
      A.largest = A.largest.filter((f) => !paths.includes(f.path));
      A.dupes = A.dupes
        .map((g) => ({ ...g, paths: g.paths.filter((p) => !paths.includes(p)) }))
        .filter((g) => g.paths.length > 1);
      paintFiles();
      paintDupes();
    });

    document.querySelectorAll('.an-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        A.tab = tab.dataset.antab;
        document.querySelectorAll('.an-tab').forEach((x) => x.classList.toggle('on', x === tab));
        document.querySelectorAll('.an-pane').forEach((p) => {
          p.classList.toggle('on', p.id === `anPane-${A.tab}`);
        });
      });
    });

    window.dw.onAnalyzeProgress((p) => {
      $('anLiveText').textContent = t('an.progress', {
        files: p.files.toLocaleString(),
        size: bytes(p.bytes),
      });
      $('anLivePath').textContent = tailPath(p.current || '', 70);
    });

    window.dw.onDupProgress((p) => {
      $('anDupStat').textContent = t('an.hashProgress', { done: p.done, total: p.total });
    });
  }

  /** Repaint everything that was rendered from cached data. Needed after a
   *  language switch: the chart, lists and header all hold finished strings,
   *  and none of them are covered by app.js's renderAll(). */
  function repaint() {
    if (!A.tree) return;
    paintChart();
    paintFolders();
    paintFiles();
    paintDupes();
    syncPicked();
    if (A.lastStats) {
      $('anSub').textContent = t('an.summary', {
        files: A.lastStats.files.toLocaleString(),
        dirs: A.lastStats.dirs.toLocaleString(),
        s: (A.lastStats.ms / 1000).toFixed(1),
      });
    }
  }

  // runScan is exposed so tests can drive a real scan without the native
  // folder dialog, which nothing can click in an automated run.
  window.DWAnalyze = { wire, paintTrend, runScan, repaint };
})();
