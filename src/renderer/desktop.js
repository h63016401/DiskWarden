'use strict';
const desktop = (() => {
  const icons = {docker:'container', dev:'code-xml', windows:'panels-top-left', ai:'sparkles'};
  const glyph = name => `<i aria-hidden="true" class="glyph" style="--icon:url('../../assets/ui/${name}.svg')"></i>`;
  const metric = (label,value) => `<div><span>${esc(t(label))}</span><strong>${esc(value)}</strong></div>`;
  const signed = n => (n < 0 ? '−' : n > 0 ? '+' : '') + bytes(n);
  const reduced = () => document.documentElement.dataset.motion === 'reduce' ||
    matchMedia('(prefers-reduced-motion: reduce)').matches;
  const sum = (list,key) => list.reduce((n,i)=>n+(i[key]||0),0);
  let total=0, counter, sources=[], lastScan, lastBatch;

  function readout(id) {
    cancelAnimationFrame(counter);
    const s=sources.find(x=>x.id===id);
    $('ringLabel').textContent = t(s ? 'nav.'+id : 'summary.total');
    $('kpiTotal').textContent = bytes(s ? s.value : total);
    $('ringCount').textContent = s ? s.pct.toFixed(1)+'%' : t('summary.count',{n:sources.filter(x=>x.value).length});
    for (const el of document.querySelectorAll('[data-source]')) {
      el.classList.toggle('hot',el.dataset.source===id);
      el.classList.toggle('muted',!!id && el.dataset.source!==id);
    }
  }

  function render() {
    const scan=state.scan;
    const ai=aiView.data();
    const items=scan?.items || [];
    const vhdx=sum(items,'fileSize');
    const old=total;
    const changed=scan!==lastScan || ai?.batch!==lastBatch;
    lastScan=scan;
    lastBatch=ai?.batch;
    $('sectionName').textContent=t('nav.'+state.view);
    $('toggleList').textContent=t($('reviewList').hidden?'summary.all':'summary.less');
    $('dashboard').hidden=state.view!=='overview';
    sources=Object.keys(icons).map((id,i)=>{
      const local=id==='ai' ? ai?.items||[] : items.filter(x=>x.group===id || id==='docker' && x.group==='vhdx');
      const value=sum(local,id==='ai'?'reclaimable':'size');
      const stats=scan?.docker?.stats;
      const cacheInUse=(stats?.buildCache||0)-(stats?.buildCacheReclaimable??stats?.buildCache??0);
      const measured=id==='docker' ? vhdx || value+cacheInUse : sum(local,'size');
      return {id, value, measured, color:`var(--chart${i})`, ready:id==='ai'?!!ai:!!scan};
    });
    total=sum(sources,'value');
    let offset=0, arcs='', legend='', rows='';
    const active=sources.filter(s=>s.value>0).length;
    for (const s of sources) {
      const {id,value,measured,color,ready}=s;
      const pct=s.pct=total?value*100/total:0;
      const style=`data-source="${id}" data-goto="${id}" style="--series:${color}"`;
      const label=esc(t('nav.'+id));
      const val=ready?bytes(value):'—';
      if (pct>0) {
        const len=active>1 ? pct-Math.min(0.36,pct/4) : pct;
        arcs+=`<circle cx="120" cy="120" r="102" pathLength="100" stroke-dasharray="${len} ${100-len}"
          stroke-dashoffset="${-offset}" ${style}><title>${label} · ${val}</title></circle>`;
        offset+=pct;
      }
      legend+=`<button ${style}><i class="dot"></i><span>${label}</span><b>${val}</b></button>`;
      const desc=id==='docker' && scan && !scan.docker.available ? t('card.docker.off') : t('summary.'+id);
      rows+=`<button class="source-grid" ${style}>
        <span class="source-label"><i class="tile">${glyph(icons[id])}</i><span>${label}<small>${esc(desc)}</small></span></span>
        <span class="share"><span><i style="transform:scaleX(${pct/100})"></i></span>${pct>0&&pct<1?'&lt;1':Math.round(pct)}%</span>
        <span>${ready?bytes(measured):'—'}</span><b>${val}</b>${glyph('chevron-right')}</button>`;
    }
    $('diskRing').innerHTML=`<circle class="base" cx="120" cy="120" r="102"/>`+arcs;
    $('legend').innerHTML=legend;
    $('sources').innerHTML=rows;
    readout();
    $('freeNow').textContent=scan?.drive?bytes(scan.drive.free):'—';
    if (!reduced() && changed && state.view==='overview') {
      const start=performance.now();
      const step=now=>{
        const f=Math.min(1,Math.max(0,(now-start)/560));
        $('kpiTotal').textContent=bytes(total+(old-total)*(1-f)**3);
        if (f<1 && !reduced()) counter=requestAnimationFrame(step);
        else $('kpiTotal').textContent=bytes(total);
      };
      counter=requestAnimationFrame(step);
      $('diskRing').animate([{opacity:0,transform:'rotate(-114deg) scale(.95)'},{opacity:1,transform:'rotate(-90deg)'}],{duration:480,easing:'ease-out'});
    }
  }

  async function paintTrend() {
    const [series,h]=await Promise.all([window.dw.historySeries(),window.dw.cleanHistory()]).catch(()=>[{},{}]);
    storageView.forecast(series.forecast);
    const pts=series.points || [];
    const has=pts.length>=2 && pts.at(-1).at>pts[0].at;
    const delta=has ? pts.at(-1).free-pts[0].free : 0;
    $('historyStats').innerHTML=metric('summary.allTime',bytes(h.total))+metric('summary.month',bytes(h.freed30))+
      metric('summary.runs',h.runs30||0)+metric('summary.net',has?signed(delta):'—');
    $('growth').innerHTML=`<h2>${esc(t('summary.growth'))}</h2>`+
      (series.growth?.map(g=>`<p>${esc(t('nav.'+g.group))}<b>${signed(g.delta)}</b></p>`).join('') || `<p>${esc(t('summary.wait'))}</p>`);
    $('trendBox').hidden=!has;
    $('trendStart').hidden=has;
    $('trendDelta').textContent=has?signed(delta):'';
    $('trendDelta').className=delta<0?'negative':'';
    $('historyChart').innerHTML=`<h2>${esc(t('trend.title'))}</h2>`;
    if (!has) {
      $('historyChart').insertAdjacentHTML('beforeend',`<div class="trend-start">${esc(t('summary.collect'))}</div>`);
      return;
    }
    const lo=Math.min(...pts.map(p=>p.free)), hi=Math.max(...pts.map(p=>p.free));
    const first=pts[0].at, span=pts.at(-1).at-first;
    const curve=pts.map(p=>[5+590*(p.at-first)/span,hi>lo?124-108*(p.free-lo)/(hi-lo):70]);
    const line='M'+curve.map(a=>a.map(v=>v.toFixed(2)).join(',')).join(' L');
    const plot=id=>`<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="var(--chart0)" stop-opacity=".28"/><stop offset="1" stop-color="var(--chart0)" stop-opacity="0"/></linearGradient></defs>
      <path d="M5 16H595 M5 70H595 M5 124H595" stroke="var(--line)" stroke-dasharray="4 4"/>
      <path fill="url(#${id})" d="${line} L595 140H5Z"/>
      <path class="trend-line spark" pathLength="1" d="${line}"/>
      <circle cx="595" cy="${curve.at(-1)[1]}" r="4" fill="var(--chart0)"/>`;
    const dates=Array.from({length:5},(_,i)=>new Date(first+span*i/4).toLocaleString(state.lang,
      span>86400000*4?{month:'numeric',day:'numeric'}:{hour:'2-digit',minute:'2-digit',second:span<240000?'2-digit':undefined}));
    const labels=[...new Set(dates)].map(d=>`<span>${esc(d)}</span>`).join('');
    $('trendSvg').innerHTML=plot('homeShade');
    $('trendStat').innerHTML=labels;
    $('historyChart').insertAdjacentHTML('beforeend',`<p>${bytes(lo)} – ${bytes(hi)}</p><svg viewBox="0 0 600 140" preserveAspectRatio="none">${plot('historyShade')}</svg><div class="trend-stat">${labels}</div>`);
    for (const svg of [$('trendSvg'),$('historyChart').querySelector('svg')]) {
      svg.onmousemove=e=>{
        const b=svg.getBoundingClientRect();
        const pos=600*(e.clientX-b.left)/b.width;
        let idx=0;
        curve.forEach(([x],i)=>{if(Math.abs(x-pos)<Math.abs(curve[idx][0]-pos)) idx=i;});
        const p=pts[idx];
        svg.parentElement.title=new Date(p.at).toLocaleString(state.lang)+' · '+bytes(p.free);
        svg.querySelector('circle').setAttribute('cx',curve[idx][0]);
        svg.querySelector('circle').setAttribute('cy',curve[idx][1]);
      };
      svg.onmouseleave=()=>{
        svg.querySelector('circle').setAttribute('cx',595);
        svg.querySelector('circle').setAttribute('cy',curve.at(-1)[1]);
      };
    }
  }

  let report, showAll=false, sequence=0;
  function paintGrowth(value) {
    report=value;
    const { increases, compared, limit }=value;
    const alerts=increases.filter(i=>i.alert);
    const label=i=>i.group==='ai'?i.name:t('item.'+i.name);
    const chip=$('growthAlert');
    chip.hidden=!alerts.length;
    chip.innerHTML=glyph('bell')+esc(t('growth.count',{n:alerts.length}));
    chip.title=alerts.length ? label(alerts[0])+' · '+signed(alerts[0].delta) : '';
    $('growthLimit').textContent=t('growth.limit',{size:bytes(limit)});
    $('growthMore').hidden=increases.length<=3;
    $('growthMore').textContent=t(showAll?'growth.less':'growth.more',{n:increases.length});
    const stamp=ms=>new Date(ms).toLocaleString(state.lang,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    const visible=showAll?increases:increases.slice(0,3);
    $('growthList').innerHTML=visible.map((i,k)=>{
      const meta=t('growth.since',{start:stamp(i.from),end:stamp(i.at)});
      return `<button class="growth-row${i.alert?' above':''}" data-growth="${k}">
        <span class="source-label"><i class="tile">${glyph(icons[i.group])}</i>
        <span>${esc(label(i))}<small>${esc(meta)}</small></span></span>
        <span class="growth-bar"><i style="transform:scaleX(${i.delta/increases[0].delta})"></i></span>
        <span class="growth-current">${esc(t('growth.current',{size:bytes(i.size)}))}</span>
        <strong>${i.alert?glyph('bell'):''}${signed(i.delta)}</strong>${glyph('chevron-right')}</button>`;
    }).join('') || `<p class="growth-empty">${esc(t(compared?'growth.steady':'growth.learning'))}</p>`;
  }

  async function refreshGrowth() {
    const ticket=++sequence;
    const result=await window.dw.growth();
    if (ticket===sequence) paintGrowth(result);
  }

  function openGrowth(event) {
    const button=event.target.closest('[data-growth]');
    if (!button) return;
    const source=report.increases[Number(button.dataset.growth)];
    selectView(source.group);
    if (source.group==='ai') return aiView.filterSource(source.name,source.at);
    const row=[...$('reviewList').querySelectorAll('.row')].find(el=>el.dataset.id===source.name);
    if (row) {
      row.focus({preventScroll:true});
      row.scrollIntoView({block:'center',behavior:reduced()?'instant':'smooth'});
    }
  }

  function expand(open) {
    $('reviewList').hidden=!open;
    $('toggleList').setAttribute('aria-expanded',String(open));
    $('toggleList').textContent=t(open?'summary.less':'summary.all');
  }

  function dial(name,done,count) {
    $(name+'Arc').style.strokeDashoffset=100-done*100/count;
    $(name==='scan'?'stageCount':'cleanCount').textContent=done+' / '+count;
  }

  let running=false;
  async function rescan() {
    if (running || state.busy || aiView.running() || $('inspector').open) return;
    running=true;
    const labels={drive:'scan.drive',docker:'group.docker',vhdx:'group.vhdx',windows:'scan.windows',ai:'nav.ai'};
    const stages=Object.keys(labels);
    const finished=new Set();
    const incomplete=new Set();
    function paint() {
      dial('scan',finished.size,stages.length);
      const pending=stages.filter(k=>!finished.has(k) && !incomplete.has(k));
      $('stageCaption').textContent=pending.length?t(labels[pending[0]]):'';
      $('scanStages').innerHTML=stages.map(k=>{
        const status=finished.has(k)?'done':incomplete.has(k)?'stopped':'check';
        return `<div class="${status}">${glyph(status==='done'?'circle-check':'clock3')}
          ${esc(t(labels[k]))}<span>${esc(t('scan.'+status))}</span></div>`;
      }).join('');
    }
    const stop=window.dw.onScanStage(k=>{ finished.add(k);paint(); });
    try {
      paint();
      $('scanDialog').showModal();
      await Promise.all([
        aiView.scan().then(ok=>{(ok?finished:incomplete).add('ai');paint();}),
        doScan().then(ok=>{
          for (const k of stages) if (k!=='ai' && !finished.has(k)) (ok?finished:incomplete).add(k);
          paint();
        })
      ]);
    } finally {
      stop();
      $('scanDialog').close();
      running=false;
    }
  }

  function wire() {
    storageView.wire();
    window.dw.onGrowth(value=>{sequence++;paintGrowth(value);});
    $('growthList').onclick=openGrowth;
    $('growthMore').onclick=()=>{showAll=!showAll;paintGrowth(report);};
    $('growthLimit').onclick=()=>{selectView('settings');$('setGrowth').focus();};
    $('openTips').onclick=()=>{
      selectView('ai');
      $('aiTabs').querySelector('[data-ai-tab="suggestions"]').click();
    };
    $('hideScan').onclick=()=>$('scanDialog').close();
    $('logArea').appendChild($('cleanLog'));
    $('logArea').insertAdjacentHTML('beforeend','<div class="cleanlog" id="emptyHistory" data-i18n="summary.empty" hidden></div>');
    $('themeFlip').onclick=()=>{
      $('setTheme').value=document.documentElement.dataset.theme==='light'?'dark':'light';
      $('setTheme').dispatchEvent(new Event('change'));
    };
    $('toggleList').onclick=()=>{
      expand($('reviewList').hidden);
      if (!$('reviewList').hidden) $('reviewList').scrollIntoView({behavior:reduced()?'instant':'smooth'});
    };
    $('setMotion').onchange=async e=>{
      const reduceMotion=e.target.checked;
      document.documentElement.dataset.motion=reduceMotion?'reduce':'auto';
      state.settings=await window.dw.setSettings({reduceMotion});
    };
    for (const event of ['pointerover','focusin','pointerout','focusout']) {
      $('dashboard').addEventListener(event,e=>{
        if (e.target.closest('[data-source]')) readout(event.endsWith('out')?undefined:e.target.closest('[data-source]').dataset.source);
      });
    }
    document.addEventListener('keydown',e=>{
      if (e.key==='Escape') {
        if (!$('confirm').hidden) ($('cNo').hidden?$('cYes'):$('cNo')).click();
        else if (!$('overlay').hidden && !$('pClose').hidden) $('pClose').click();
      }
      if (e.target.id==='chkAll' && ['Enter',' '].includes(e.key)) { e.preventDefault(); e.target.click(); }
    });
    const modal=()=>{
      document.querySelector('.shell').inert=!$('confirm').hidden || !$('overlay').hidden;
    };
    for (const id of ['confirm','overlay']) new MutationObserver(modal).observe($(id),{attributeFilter:['hidden']});
  }

  return { render, wire, expand, paintTrend, refreshGrowth, metric, glyph, signed, sum, dial, rescan };
})();
