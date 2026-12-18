'use strict';
// Analyze view: sunburst, large files, file types, project junk, changes,
// duplicates, trend chart.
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
    extensions: [],    // {ext, kind, size, count} largest first
    projects: [],      // regenerable project dirs {path, project, kind, size, files, mtime}
    diff: null,        // {total, changes, deltaByPath, prevAt} vs. the previous run
    dupes: [],
    lastStats: null,   // kept so a language switch can redraw the summary line
    picked: new Set(), // file paths ticked for the recycle bin
    pickedProj: new Set(), // project dirs ticked for removal
    running: false,
    tab: 'folders',physical:false,snapshots:[],sessions:[],parents:[],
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

  // Signed size for the changes list: "+1.2 GB" / "−340 MB".
  const signed = (n) => (n < 0 ? '−' : '+') + bytes(Math.abs(n));

  // ------------------------------------------------------- row actions --

  // Two icon buttons every path row gets: open in Explorer, copy the path.
  // Rendered inline (not a context menu) so they are discoverable; shown on
  // hover by CSS so a list of sixty rows is not sixty pairs of icons.
  const ICON_REVEAL = '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>';
  const ICON_COPY = '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 012-2h10"/></svg>';
  const rowActs = (p) =>
    `<span class="row-acts">
       <button class="icon-btn" data-act="reveal" data-p="${esc(p)}" title="${esc(t('an.reveal'))}">${ICON_REVEAL}</button>
       <button class="icon-btn" data-act="copy" data-p="${esc(p)}" title="${esc(t('an.copyPath'))}">${ICON_COPY}</button>
     </span>`;

  /** Returns true when the click was on an action button and has been handled,
   *  so the row's own click (drill, tick) must not also fire. */
  function handleRowAct(e) {
    const b = e.target.closest('.icon-btn[data-act]');
    if (!b) return false;
    e.stopPropagation();
    const p = b.dataset.p;
    if (b.dataset.act === 'reveal') window.dw.revealPath(p);
    else if (b.dataset.act === 'copy') {
      window.dw.copyText(p);
      flash(b);
    }
    return true;
  }

  // Brief confirmation on the copy button: the clipboard gives no feedback.
  function flash(el) {
    el.classList.add('did');
    setTimeout(() => el.classList.remove('did'), 900);
  }

  // ------------------------------------------------------------- chart --

  let useTree = false;
  function paintChart() {
    const wrap = $('sunWrap');
    if (!A.focus) return;

    wrap.querySelector('.sun-svg')?.remove();
    $('chartPicker').hidden=false;
    $('mapTree').classList.toggle('active',useTree);
    $('mapRing').classList.toggle('active',!useTree);
    $('sunCenter').hidden=useTree;
    wrap.classList.remove('hovering');
    const svg = useTree ? window.Sunburst.renderTree(A.focus,t('map.other'),bytes) : window.Sunburst.renderSunburst(A.focus, {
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
      if (canDrill(node)) focusNode(node);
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

  /** A folder worth drilling into: it has children, loaded or not. */
  const canDrill = (node) => !!(node && (node.more || (node.children && node.children.length)));

  // The renderer holds only the top few levels of the tree. A node marked
  // `more` has children the main process kept but has not sent; the chart
  // draws RINGS levels below the focus, so before focusing make sure that many
  // levels are actually here, and fetch them if not. One IPC round-trip
  // against an in-memory tree: no re-walk, no visible delay.
  const RINGS = 3;

  function incomplete(node, levels) {
    if (!node || levels <= 0) return false;
    if (node.more) return true;
    return (node.children || []).some((c) => incomplete(c, levels - 1));
  }

  async function loadInto(node) {
    const r = await window.dw.analyzeSubtree(node.path, RINGS + 1);
    if (!r?.ok || !r.node) return;
    metric(r.node);
    node.children = r.node.children || [];
    node.more = false;
  }

  function applyFocus(node) {
    A.focus = node;
    A.trail = trailTo(node);
    if(window.dw.readOnly && A.tab!=='changes'){
      $('scanNotice').textContent=indicators(node);
      clearTimeout(A.snapshotTimer);
      A.snapshotTimer=setTimeout(snapshotControls,80);
    }else snapshotControls();
    paintChart();
    paintFolders();
  }

  // Synchronous when the levels are already here, so a click repaints in the
  // same tick as before; only a node that needs fetching goes through a
  // promise.
  function focusNode(node) {
    if (!A.saved && incomplete(node, RINGS)) {
      loadInto(node).then(() => applyFocus(node));
      return;
    }
    applyFocus(node);
  }

  function paintCrumbs() {
    const box = $('anCrumbs');
    box.innerHTML = '';
    for(const ancestor of A.parents){
      const up=document.createElement('button');
      up.className='crumb';up.textContent=ancestor.name+' ›';up.title=ancestor.path;
      up.onclick=()=>runScan(ancestor.path,{recall:A.sessions.includes(ancestor.path)});
      box.appendChild(up);
    }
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
    const kids = [...(A.focus?.children || [])];
    if($('folderOrder').value==='name') kids.sort((a,b)=>a.name.localeCompare(b.name));
    kids.length=Math.min(kids.length,200);
    if (!kids.length) {
      list.innerHTML = `<div class="empty">${esc(t('an.noSub'))}</div>`;
      return;
    }
    const max = Math.max(1,...kids.map(k=>k.size));
    const deltas = A.diff?.deltaByPath || null;
    list.innerHTML = kids
      .map((c, i) => {
        const pct = ((c.size / (A.focus.size || 1)) * 100).toFixed(1);
        // Growth since the previous analysis, where known (top two levels).
        // Under 1 MB is noise from logs and caches, not a change worth a badge.
        const d = deltas && Object.prototype.hasOwnProperty.call(deltas, c.path) ? deltas[c.path] : null;
        const badge = d !== null && Math.abs(d) >= 1048576
          ? `<span class="delta ${d > 0 ? 'up' : 'down'}">${esc(signed(d))}</span>`
          : '';
        return `<div class="an-row an-share stagger" style="--i:${Math.min(i, 14)};--w:${(c.size / max) * 100}%" data-path="${esc(c.path)}">
          <span class="an-dot" style="background:${window.Sunburst.segColor(0, i, false)}"></span>
          <div><div class="an-row-name">${esc(c.name)}${badge}</div>
               <div class="an-row-sub">${pct}% · ${t('an.filesN', { n: c.files })} ${esc(indicators(c))}</div></div>
          ${rowActs(c.path)}
          <span class="an-row-size">${bytes(c.size)}</span>
        </div>`;
      })
      .join('');

    list.querySelectorAll('.an-row').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (handleRowAct(e)) return;
        const n = findNode(A.tree, row.dataset.path);
        if (n) focusNode(n);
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
            ${f.protected ? desktop.glyph('lock-keyhole') : `<span class="chk ${on ? 'on' : ''}"></span>`}
          <div><div class="an-row-name">${esc(baseName(f.path))}</div>
               <div class="an-row-sub">${esc(tailPath(f.path, 46))}</div></div>
          ${rowActs(f.path)}
          <span class="an-row-size">${bytes(f.size)}</span>
        </div>`;
      })
      .join('');

    list.querySelectorAll('.an-row').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (handleRowAct(e)) return;
        const p = row.dataset.path;
          if (!row.querySelector('.chk')) return;
          if (A.picked.has(p)) A.picked.delete(p);
        else A.picked.add(p);
        row.querySelector('.chk').classList.toggle('on', A.picked.has(p));
        syncPicked();
      });
    });
  }

  // File types: which kinds of files the bytes are. Read-only — there is no
  // sensible "delete all .mp4" action, so this pane only informs.
  function paintTypes() {
    const list = $('anTypes');
    if (!A.extensions.length) {
      list.innerHTML = `<div class="empty">${esc(t('an.noFiles'))}</div>`;
      return;
    }
    const total = A.lastStats?.bytes || A.tree?.size || 1;
    const max = A.extensions[0].size || 1;
    list.innerHTML = A.extensions
      .map((x, i) => {
        const name = x.ext === null
          ? t('an.type.rest', { n: x.kinds })
          : x.ext === '' ? t('an.type.none') : x.ext;
        const kind = x.ext === null ? '' : t(`an.kind.${x.kind}`);
        const pct = ((x.size / total) * 100).toFixed(1);
        return `<div class="an-row an-share an-row-static stagger" style="--i:${Math.min(i, 14)};--w:${(x.size / max) * 100}%">
          <span class="an-dot" style="background:${window.Sunburst.segColor(0, i, false)}"></span>
          <div><div class="an-row-name">${esc(name)}${kind ? `<span class="kind">${esc(kind)}</span>` : ''}</div>
               <div class="an-row-sub">${pct}% · ${t('an.filesN', { n: x.count.toLocaleString() })}</div></div>
          <span class="an-row-size">${bytes(x.size)}</span>
        </div>`;
      })
      .join('');
  }

  // Project junk: node_modules and friends, outermost only, biggest first.
  // Each row names the PROJECT (the folder that owns the junk) because that is
  // what the user recognises; the junk folder's own name is in the sub line.
  function ageText(mtime) {
    if (!mtime) return '';
    const days = Math.floor((Date.now() - mtime) / 86400000);
    if (days < 1) return t('an.proj.today');
    if (days < 60) return t('an.proj.days', { n: days });
    return t('an.proj.months', { n: Math.round(days / 30) });
  }

  function paintProjects() {
    const list = $('anProjects');
    const stat = $('anProjStat');
    const filter=(id,pairs)=>{
      const el=$(id), value=el.value;
      el.innerHTML=pairs.map(([k,name])=>`<option value="${esc(k)}">${esc(name)}</option>`).join('');
      if (pairs.some(([k])=>k===value)) el.value=value;
      return el.value;
    };
    const age=Number(filter('projectAge',[['0',t('devtools.age')],...[30,90,180].map(n=>[String(n),t('devtools.days',{n})])]));
    const type=filter('projectType',[['',t('devtools.type')],...[...new Set(A.projects.map(p=>p.kind))].map(k=>[k,t('an.kind.'+k)])]);
    const matches=A.projects.filter(p=>(!type || p.kind===type) && (!age || p.mtime && Date.now()-p.mtime>=age*86400000));
    if (!matches.length) {
      list.innerHTML = `<div class="empty">${esc(t('an.proj.none'))}</div>`;
      stat.textContent = '';
      syncProj();
      return;
    }
    const total = matches.reduce((a, b) => a + b.size, 0);
    stat.textContent = t('an.proj.stat', { n: matches.length, size: bytes(total) });
    const max = matches[0].size || 1;
    list.innerHTML = matches
      .map((p, i) => {
        const on = A.pickedProj.has(p.path);
        const age = ageText(p.mtime);
        return `<div class="an-row an-share stagger" style="--i:${Math.min(i, 14)};--w:${(p.size / max) * 100}%" data-path="${esc(p.path)}" title="${esc(p.path)}">
            ${p.protected ? desktop.glyph('lock-keyhole') : `<span class="chk ${on ? 'on' : ''}"></span>`}
          <div><div class="an-row-name">${esc(baseName(p.project))}<span class="kind">${esc(t(`an.kind.${p.kind}`))}</span></div>
               <div class="an-row-sub">${esc(baseName(p.path))} · ${esc(tailPath(p.project, 40))}${age ? ` · ${esc(age)}` : ''}</div></div>
          ${rowActs(p.path)}
          <span class="an-row-size">${bytes(p.size)}</span>
        </div>`;
      })
      .join('');

    list.querySelectorAll('.an-row').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (handleRowAct(e)) return;
        const p = row.dataset.path;
          if (!row.querySelector('.chk')) return;
          if (A.pickedProj.has(p)) A.pickedProj.delete(p);
        else A.pickedProj.add(p);
        row.querySelector('.chk').classList.toggle('on', A.pickedProj.has(p));
        syncProj();
      });
    });
    syncProj();
  }

  function syncProj() {
    const n = A.pickedProj.size;
    const btn = $('btnProjRemove');
    btn.disabled = n === 0 || !!A.reviewing;
    let total = 0;
    A.projects.forEach((p) => { if (A.pickedProj.has(p.path)) total += p.size; });
    btn.textContent = n ? t('an.proj.removeN', { n, size: bytes(total) }) : t('an.proj.remove');
  }

  async function removeProjects() {
    const paths=[...A.pickedProj];
    if (!paths.length || A.reviewing) return;
    A.reviewing=true;
    syncProj();
    const problem=(reason,rows=[])=>{
      const why=reason==='busy'?t('repair.busy'):t('an.proj.'+(['limit','locked','protected'].includes(reason)?reason:'changed'));
      const names=rows.slice(0,3).map(x=>x.path).join(' · ');
      window.DW.showBanner([why,names].filter(Boolean).join(' · '),'warn',
        {operation:'analysis',reason,selected:paths.length,failed:rows.length||1});
    };
    try{
      $('anProjStat').textContent=t('an.proj.checking');
      const plan=await window.dw.removeProjects('review',paths);
      if(!plan.token) return problem(plan.reason,plan.skipped);
      const total=plan.items.reduce((n,item)=>n+item.size,0);
      const list=plan.items.map(i=>`<li>${esc(i.path)} · ${esc(bytes(i.size))} · ${esc(t('an.proj.fileCount',{n:i.files.toLocaleString(window.DW.lang())}))}</li>`).join('');
      const ok=await window.DW.confirmDialog({
        title:t('an.proj.confirmTitle',{n:plan.items.length,size:bytes(total)}),
        bodyHtml:`<div class="c-warn"><b>${esc(t('an.proj.confirmWarn'))}</b><br>${esc(t('an.proj.confirmBody'))}</div>`+
          (plan.skipped.length?`<p>${esc(t('an.proj.held',{n:plan.skipped.length}))}</p>`:'')+`<ul>${list}</ul>`,
        yesLabel:t('an.proj.confirmYes'),danger:true
      });
      if(!ok) return;
      $('anProjStat').textContent=t('an.proj.removing');
      const result=await window.dw.removeProjects('execute',plan.token);
      if(result.reason) return problem(result.reason);
      const gone=new Set(result.results.filter(x=>x.ok).map(x=>x.path));
      const kept=plan.skipped.concat(result.results.filter(x=>!x.ok));
      A.projects=A.projects.filter(p=>!gone.has(p.path));
      A.pickedProj.clear();
      if(kept.length){
        window.DW.showBanner(t('an.proj.donePartial',{n:gone.size,size:bytes(result.freed),failed:kept.length})+
          ' · '+t('an.proj.'+(['limit','locked','protected'].includes(kept[0].reason)?kept[0].reason:'changed')),
          'warn',{operation:'analysis',reason:'partial',failed:kept.length,selected:paths.length});
      }else window.DW.showBanner(t('an.proj.done',{n:gone.size,size:bytes(result.freed)}),'ok');
    }catch{problem('unavailable');}
    finally{
      await window.dw.removeProjects('cancel').catch(()=>{});
      A.reviewing=false;
      paintProjects();
    }
  }

  // Changes since the previous analysis of the same root.
  function paintChanges() {
    const list = $('anChanges');
    const stat = $('anChangeStat');
    if (!A.diff) {
      stat.textContent = '';
      list.innerHTML = `<div class="empty">${esc(t('an.chg.first'))}</div>`;
      return;
    }
    const when = new Date(A.diff.prevAt).toLocaleString(window.DW.lang(), { dateStyle: 'medium', timeStyle: 'short' });
    const tot = A.diff.total;
    stat.innerHTML = `${esc(t('an.chg.since', { when }))} <span class="delta ${tot > 0 ? 'up' : tot < 0 ? 'down' : ''}">${esc(signed(tot))}</span>`;
    if(tot===null) stat.textContent=t('snap.partial');
    if(A.to!==A.snapshots.at(-1)?.id) stat.textContent+=' · '+t('snap.older');
    const rows = (A.diff.changes || []).filter((c) => Math.abs(c.delta) >= 1048576);
    if (!rows.length) {
      list.innerHTML = `<div class="empty">${esc(t('an.chg.none'))}</div>`;
      return;
    }
    if($('snapSort').value==='delta') rows.sort((x,y)=>y.delta-x.delta);
    const max = Math.max(1,...rows.map(r=>Math.abs(r.delta)));
    list.innerHTML = rows
      .map((c, i) => {
        const dir = c.delta > 0 ? 'up' : 'down';
        const sub = c.status === 'new' ? t('an.chg.new')
          : c.status === 'gone' ? t('an.chg.gone')
            : t('an.chg.was', { from: bytes(c.prevSize), to: bytes(c.size) });
        return `<div class="an-row an-share an-share-${dir} stagger" style="--i:${Math.min(i, 14)};--w:${(Math.abs(c.delta) / max) * 100}%" data-path="${esc(c.path)}" title="${esc(c.path)}">
          <span class="an-dot ${dir}"></span>
          <div><div class="an-row-name">${esc(c.name)}</div>
               <div class="an-row-sub">${esc(tailPath(c.path, 44))} · ${esc(sub)}</div></div>
          ${c.status === 'gone' ? '' : rowActs(c.path)}
          <span class="an-row-size delta ${dir}">${esc(signed(c.delta))}</span>
        </div>`;
      })
      .join('');

    list.querySelectorAll('.an-row').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (handleRowAct(e)) return;
        // Jump the chart to the folder, when it is still in the tree.
        const n = findNode(A.tree, row.dataset.path);
        if (!n) window.DW.showBanner(t('snap.location'));
        else {
          focusNode(n);
          switchTab('folders');
        }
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
              return i === 0 || g.protected?.includes(p)
              ? `<div class="an-dup-file" title="${esc(p)}"><span class="an-dup-keep">${esc(t('an.keep'))}</span><span class="an-dup-path">${esc(tailPath(p))}</span>${rowActs(p)}</div>`
              : `<div class="an-dup-file" data-path="${esc(p)}" title="${esc(p)}"><span class="chk ${on ? 'on' : ''}"></span><span class="an-dup-path">${esc(tailPath(p))}</span>${rowActs(p)}</div>`;
          })
          .join('');
        return `<div class="an-dup-group stagger" style="--i:${Math.min(gi, 14)}">
          <div class="an-dup-title"><b>${esc(baseName(g.paths[0]))}</b>
            <span class="an-row-size">${bytes(g.size)} × ${g.paths.length}</span></div>
          ${files}</div>`;
      })
      .join('');

    list.querySelectorAll('.an-dup-file').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (handleRowAct(e)) return;
        const p = row.dataset.path;
        if (!p) return; // the KEEP row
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

  // ------------------------------------------------------------ recent --

  // Folders analysed before, one click away. The native picker is the slow
  // part of re-analysing the same project every week.
  function paintRecent(roots) {
    const box = $('anRecent');
    const chips = $('anRecentChips');
    const list = Array.isArray(roots) ? roots : [];
    box.hidden = list.length === 0;
    chips.innerHTML = list
      .map((r) => `<button class="chip" data-root="${esc(r)}" title="${esc(r)}">${esc(r.length > 44 ? '…' + r.slice(-42) : r)}</button>`)
      .join('');
    chips.querySelectorAll('.chip').forEach((c) => {
      c.addEventListener('click', () => {
        if (!A.running) runScan(c.dataset.root);
      });
    });
  }

  // -------------------------------------------------------------- scan --

  function setRunning(on) {
    A.running = on;
    $('anLive').hidden = !on;
    $('anGrid').inert=on;
    $('scanControls').inert=on;
    $('scanSessions').inert=on;
    A.paused=false;
    $('anPause').hidden=!on;
    $('anPause').textContent=t('snap.pause');
    $('anLive').classList.remove('paused');
    $('btnAnCancel').hidden = !on;
    $('btnPickFolder').disabled = on;
    $('btnScanDrive').disabled = on;
    document.querySelectorAll('#anRecentChips .chip').forEach((c) => { c.disabled = on; });
  }

  async function runScan(root,{branch=false,recall=false}={}) {
    if (!root || A.running) return;
    const scroller=$('anPane-folders'),scroll=branch?scroller.scrollTop:0;
    const parentTrail=branch?[...A.parents,...A.trail.slice(0,-1).map(n=>({path:n.path,name:n.name}))]:[];
    $('batchRows').replaceChildren();$('anBatches').hidden=true;
    A.picked.clear();
    A.pickedProj.clear();
    syncPicked();
    setRunning(true);
    $('anEmpty').hidden = true;
    $('anLiveText').textContent = t('an.starting');
    $('anLivePath').textContent = root;

    let res;
    try{ res=await (recall?window.dw.analyzeRecall(root):window.dw.analyzeStart(root,4)); }
    catch(e){res={ok:false,errorText:e.message};}
    setRunning(false);

    if (!res.ok) {
      if (!res.cancelled) window.DW.showBanner(t('an.failed', { msg: res.errorText || '' }),'error',{operation:'analysis',reason:'failed',failed:1});
      if (!A.tree) $('anEmpty').hidden = false;
      return;
    }

    A.saved=!!res.saved;
    A.parents=parentTrail;
    A.sessions=res.recentRoots||A.sessions;
    $('scanSessions').hidden=A.sessions.length<2;
    $('scanSessions').innerHTML=esc(t('snap.open'))+' '+A.sessions.map((p,n)=>`<button data-session="${n}" title="${esc(p)}" ${root===p?'disabled':''}>${esc(tailPath(p,24))}</button>`).join('');
    $('scanSessions').onclick=e=>{
      const p=A.sessions[Number(e.target.dataset.session)];
      if(p) runScan(p,{recall:true});
    };
    A.snapshots=res.snapshots||[];
    A.from=res.from;A.to=res.to;
    A.tree = res.root;
    metric(A.tree);
    $('scanControls').hidden=false;
    for(const tab of document.querySelectorAll('.an-tab')) tab.hidden=A.saved && !['folders','changes'].includes(tab.dataset.antab);
    if(A.saved || branch) switchTab('folders');
    A.largest = res.largest || [];
    A.extensions = res.extensions || [];
    A.projects = res.projects || [];
    A.diff = res.diff || null;
    A.dupes = [];
    A.lastStats = res.stats;
    $('anDupStat').textContent = t('an.dupCandidates', { n: res.dupCandidates || 0 });
    $('anGrid').hidden = false;
    $('anTotal').textContent = bytes(A.tree.size);
    $('anSub').textContent = t('an.summary', {
      files: res.stats.files<1000?String(res.stats.files):res.stats.files.toLocaleString(),
      dirs: res.stats.dirs<1000?String(res.stats.dirs):res.stats.dirs.toLocaleString(),
      s: (res.stats.ms / 1000).toFixed(1),
    });
    if (res.recentRoots) paintRecent(res.recentRoots);

    // Tab badges: how many project dirs, whether anything changed.
    const projTab = document.querySelector('.an-tab[data-antab="projects"]');
    if (projTab) projTab.dataset.badge = A.projects.length ? String(A.projects.length) : '';
    const chgTab = document.querySelector('.an-tab[data-antab="changes"]');
    if (chgTab) chgTab.dataset.badge = A.diff && A.diff.total ? (A.diff.total > 0 ? '▲' : '▼') : '';

    focusNode(A.tree);
    if(A.saved) $('anSub').textContent=t('snap.saved');
    if(A.physical) await refreshDiff();
    if(branch || !window.dw.readOnly)scroller.scrollTop=scroll;
    if(window.dw.readOnly){
      // Avoid creating hundreds of off-screen rows while the chart opens.
      // The active pane is always current, including keyboard navigation.
      paintActivePane();
    }else{
      paintFiles();
      paintTypes();
      paintProjects();
      paintChanges();
      paintDupes();
    }
  }

  function paintActivePane(){
    const fn={files:paintFiles,types:paintTypes,projects:paintProjects,changes:paintChanges,dupes:paintDupes}[A.tab];
    if(fn)fn();
  }

  // ------------------------------------------------------------- trend --

  const paintTrend = () => desktop.paintTrend();

  // -------------------------------------------------------------- wire --

  function switchTab(name) {
    A.tab = name;
    if(A.tree&&window.dw.readOnly){
      if(name==='changes'){clearTimeout(A.snapshotTimer);snapshotControls();}
      paintActivePane();
    }
    document.querySelectorAll('.an-tab').forEach((x) => x.classList.toggle('on', x.dataset.antab === name));
    document.querySelectorAll('.an-pane').forEach((p) => {
      p.classList.toggle('on', p.id === `anPane-${name}`);
    });
  }

  const label=x=>(x.name||new Date(x.at).toLocaleString(window.DW.lang(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}))+(x.partial?' *':'');
  function indicators(node){
    const notes=[];
    if(node.partial) notes.push(t('snap.partial'));
    if(node.attrUnknown) notes.push(t('snap.attrs'));
    for(const [key,n] of [['links',node.links],['online',node.cloud],['sparse',node.sparse]])
      if(n) notes.push(t('snap.'+key,{n}));
    return notes.join(' · ');
  }
  function metric(node){
    node.logical??=node.size;
    node.size=A.physical?(node.allocated??node.logical):node.logical;
    for(const c of node.children||[]) metric(c);
    node.children?.sort((x,y)=>y.size-x.size);
  }
  function snapshotControls(){
    const rows=A.snapshots||[];
    const index=rows.findIndex(r=>r.id===A.to);
    for(const [id,items,value] of [['snapFrom',rows.slice(0,Math.max(index,0)),A.from],['snapTo',rows.length>1?rows.slice(1):rows,A.to]]){
      const field=$(id);
      field.replaceChildren(...items.map(r=>new Option(label(r),r.id,false,r.id===value)));
      field.disabled=!items.length;
      field.title=items.length?new Date(items.find(x=>x.id===value)?.at||items[0].at).toLocaleString(window.DW.lang()):'';
    }
    $('nameSnap').disabled=!rows.length;
    $('scanNotice').textContent=[A.saved?t('snap.saved'):'',rows.length?'':t('snap.nodata'),indicators(A.focus||A.tree)].filter(Boolean).join(' · ');
  }
  async function refreshDiff(){
    const {from,to,physical}=A;
    const diff=from?await window.dw.analyzeCompare(from,to,physical):null;
    if(A.from!==from || A.to!==to || physical!==A.physical) return;
    A.diff=diff;
    paintChanges();
    paintFolders();
  }
  function preview(branch){
    if(!branch || !A.running) return;
    $('anBatches').hidden=false;
    const row=document.createElement('details');
    row.innerHTML=`<summary><b>${esc(tailPath(branch.path,58))}</b> · ${bytes(branch.size)} ${branch.partial?esc(t('snap.partial')):''}</summary>
      <button>${esc(branch.path)} ↗</button>`+branch.children.map(c=>`<div>${esc(c.name)} · ${bytes(c.size)}</div>`).join('');
    row.querySelector('button').onclick=()=>window.dw.revealPath(branch.path);
    $('batchRows').appendChild(row);
  }
  function wireScans(){
    $('folderOrder').onchange=paintFolders;
    $('snapSort').onchange=paintChanges;
    $('snapFrom').onchange=()=>{ A.from=$('snapFrom').value;refreshDiff(); };
    $('snapTo').onchange=()=>{
      A.to=$('snapTo').value;
      const index=A.snapshots.findIndex(s=>s.id===A.to);
      if(A.snapshots.findIndex(s=>s.id===A.from)>=index) A.from=A.snapshots[index-1]?.id;
      snapshotControls();
      refreshDiff();
    };
    $('nameSnap').onclick=()=>{
      $('snapText').value=A.snapshots.find(s=>s.id===A.to)?.name||'';
      $('snapName').showModal();
      $('snapText').select();
    };
    $('saveSnapshot').onclick=async()=>{
      const rows=await window.dw.analyzeRename(A.to,$('snapText').value).catch(()=>null);
      if(!rows) return window.DW.showBanner(t('snap.nodata'));
      A.snapshots=rows;
      snapshotControls();
    };
    $('snapText').onkeydown=e=>{if(e.key==='Enter') $('saveSnapshot').click();};
    $('scanMetric').onclick=e=>{
      const mode=e.target.closest('[data-mode]')?.dataset.mode;
      if(!mode || !A.tree || A.running) return;
      A.physical=mode==='allocated';
      for(const b of $('scanMetric').children){
        b.classList.toggle('active',b.dataset.mode===mode);
        b.setAttribute('aria-pressed',String(b.dataset.mode===mode));
      }
      metric(A.tree);
      $('anTotal').textContent=bytes(A.tree.size);
      A.diff=null;
      paintChart();paintFolders();refreshDiff();
    };
    $('scanBranch').onclick=()=>{
      if(A.focus) runScan(A.focus.path,{branch:true});
    };
    $('anPause').onclick=async()=>{
      const paused=await window.dw.analyzePause(!A.paused);
      if(!A.running) return;
      A.paused=paused;
      $('anPause').textContent=t(paused?'snap.resume':'snap.pause');
      $('anLive').classList.toggle('paused',paused);
    };
    $('btnScanDrive').onclick=async()=>{
      const drives=await window.dw.analyzeDrives();
      $('driveRows').innerHTML=drives.map((d,i)=>`<label><input type="checkbox" value="${esc(d)}" ${i?'':'checked'}>${esc(d)}</label>`).join('');
      const sync=()=>$('scanQueue').disabled=!$('driveRows').querySelector('input:checked');
      $('driveRows').onchange=sync;sync();
      $('driveChoice').showModal();
    };
    $('scanQueue').onclick=async()=>{
      A.stopping=false;
      const queue=Array.from($('driveRows').querySelectorAll('input:checked'),x=>x.value);
      for(const root of queue){
        if(A.stopping) break;
        await runScan(root);
      }
    };
    $('btnAnCancel').onclick=()=>{A.stopping=true;window.dw.analyzeCancel();};
  }

  function wire() {
    wireScans();
    $('mapTree').onclick=()=>{ useTree=true; paintChart(); };
    $('mapRing').onclick=()=>{ useTree=false; paintChart(); };
    for (const id of ['sunWrap','anFolders']) {
      const box=$(id);
      const reset=()=>document.querySelectorAll('.linked').forEach(el=>el.classList.remove('linked'));
      box.addEventListener('mouseover',e=>{
        reset();
        const path=e.target.closest('[data-path]')?.dataset.path;
        if (!path) return;
        const other=id==='sunWrap'?'anFolders':'sunWrap';
        $(other).querySelectorAll('[data-path]').forEach(el=>el.classList.toggle('linked',el.dataset.path===path));
      });
      box.addEventListener('mouseleave',reset);
    }
    $('btnPickFolder').addEventListener('click', async () => {
      const p = await window.dw.pickFolder();
      if (p) runScan(p);
    });



    // The focused folder itself, from the breadcrumb bar.
    $('btnAnReveal').addEventListener('click', () => {
      if (A.focus) window.dw.revealPath(A.focus.path);
    });
    $('btnAnCopy').addEventListener('click', (e) => {
      if (!A.focus) return;
      window.dw.copyText(A.focus.path);
      flash(e.currentTarget);
    });

    $('projectFilters').onchange=()=>{ A.pickedProj.clear(); paintProjects(); };
    $('btnProjRemove').addEventListener('click', removeProjects);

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
      document.querySelectorAll('#anPane-files .chk.on, #anPane-dupes .chk.on').forEach((c) => c.classList.remove('on'));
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
      const gone=new Set(r.results.filter(x=>x.ok).map(x=>x.path));
      A.largest = A.largest.filter((f) => !gone.has(f.path));
      A.dupes = A.dupes
        .map((g) => ({ ...g, paths: g.paths.filter((p) => !gone.has(p)) }))
        .filter((g) => g.paths.length > 1);
      paintFiles();
      paintDupes();
    });

    document.querySelectorAll('.an-tab').forEach((tab) => {
      tab.addEventListener('click', () => switchTab(tab.dataset.antab));
    });

    window.dw.onAnalyzeProgress((p) => {
      preview(p.branch);
      $('anLiveText').textContent = t('an.progress', {
        files: p.files.toLocaleString(),
        size: bytes(p.bytes),
      });
      $('anLivePath').textContent = tailPath(p.current || '', 70);
    });

    window.dw.onDupProgress((p) => {
      $('anDupStat').textContent = t('an.hashProgress', { done: p.done, total: p.total });
    });

    // Recent roots come with the settings; paint them before any scan.
    window.dw.getSettings().then((s) => paintRecent(s.recentRoots)).catch(() => {});
  }

  /** Repaint everything that was rendered from cached data. Needed after a
   *  language switch: the chart, lists and header all hold finished strings,
   *  and none of them are covered by app.js's renderAll(). */
  function repaint() {
    window.dw.getSettings().then((s) => paintRecent(s.recentRoots)).catch(() => {});
    if (!A.tree) return;
    paintChart();
    paintFolders();
    paintFiles();
    paintTypes();
    paintProjects();
    paintChanges();
    paintDupes();
    syncPicked();
    if(A.saved) $('anSub').textContent=t('snap.saved');
    else if (A.lastStats) {
      $('anSub').textContent = t('an.summary', {
        files: A.lastStats.files.toLocaleString(),
        dirs: A.lastStats.dirs.toLocaleString(),
        s: (A.lastStats.ms / 1000).toFixed(1),
      });
    }
  }

  // runScan is exposed so tests can drive a real scan without the native
  // folder dialog, which nothing can click in an automated run.
  window.DWAnalyze = { wire, paintTrend, runScan, repaint, switchTab };
})();
