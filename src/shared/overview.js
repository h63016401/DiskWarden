'use strict';
// Used by the dashboard and the main-process report. Never include paths,
// file names, installed apps or a raw scan in the exported data.
const overviewData=(()=>{
  const groups=['docker','dev','windows','ai'];
  const sum=(items,key)=>items.reduce((n,i)=>n+(i[key]||0),0);
  function amounts(items){
    const complete=items.filter(x=>!x.partial);
    return {host:sum(complete.filter(i=>i.group!=='docker'),'size'),
      internal:sum(complete.filter(i=>i.group==='docker'),'size'),partial:items.length!==complete.length};
  }
  function processed(c){return c.schema===2 && c.source!=='analyze'?c.freed||0:0;}
  function sources(scan,ai){
    const items=scan?.items||[];
    const disk=sum(items,'fileSize');
    return groups.map((id,i)=>{
      const local=id==='ai' ? ai?.items||[] : items.filter(x=>x.group===id || id==='docker' && x.group==='vhdx');
      const {host,internal,partial}=amounts(local);
      const value=id==='ai'?sum(local,'reclaimable'):host;
      const stats=scan?.docker?.stats;
      const inUse=(stats?.buildCache||0)-(stats?.buildCacheReclaimable??stats?.buildCache??0);
      const measured=id==='docker'?disk || internal+inUse:sum(local,'size');
      return {id,value,internal,partial,measured,color:'var(--chart'+i+')',ready:id==='ai'?!!ai:!!scan};
    });
  }
  function recommendations(scan,ai,settings={}){
    const pref=settings.homePriority, min=[0,100,1024].includes(settings.homeMinimum)?settings.homeMinimum:0;
    const choices=[];
    for(const item of scan?.items||[]){
      if(item.risk!=='safe'||item.partial||item.needsAdmin||item.group==='vhdx'||!groups.includes(item.group)) continue;
      choices.push({group:item.group,item,size:item.size});
    }
    const suggested=new Set((ai?.suggestions||[]).map(s=>s.id));
    for(const item of ai?.items||[]){
      if(suggested.has(item.id)&&item.group==='tools'&&item.risk==='safe'&&!item.partial)
        choices.push({group:'ai',item,size:item.reclaimable});
    }
    return choices.filter(x=>x.size>0 && x.size>=min*1048576)
      .sort((a,b)=>Number(b.group===pref)-Number(a.group===pref)||b.size-a.size);
  }
  function report(scan,ai,history,clean,now=Date.now()) {
    const rows=sources(scan,ai);
    const series=history.filter(p=>p.at>=now-30*86400000 && p.at<=now && p.total===scan.drive?.total &&
      (!p.letter||p.letter===scan.drive?.letter) && Number.isFinite(p.free));
    const recent=clean.filter(p=>p.at>=now-30*86400000);
    const days=new Map();
    for (const p of series) days.set(Math.floor(p.at/86400000),p.free);
    return {at:now,free:scan.drive?.free,total:scan.drive?.total,estimate:sum(rows,'value'),rows,
      samples:series.length,points:[...days.values()],net:series.length<2?null:series.at(-1).free-series[0].free,
      days:scan.forecast?.days,rate:scan.forecast?.rate,runs:recent.length,freed:recent.reduce((n,c)=>n+processed(c),0),legacy:recent.filter(c=>c.schema!==2).length,
      events:recent.slice(-4).reverse().map(c=>({at:c.at,bytes:processed(c),pending:c.pending||0,old:c.schema!==2}))};
  }
  function content(data,t,bytes,lang) {
    const value=n=>Number.isFinite(n)?bytes(n):'—';
    const net=data.net==null?'—':(data.net>0?'+':data.net<0?'−':'')+value(Math.abs(data.net));
    const summary=[
      ['home.free',value(data.free)],['summary.estimate',value(data.estimate)],
      ['summary.month',value(data.freed)],['summary.net',net]
    ];
    const pts=data.points, lo=Math.min(...pts), hi=Math.max(...pts);
    const line=pts.map((p,i)=>[6+588*i/Math.max(1,pts.length-1),hi===lo?45:84-78*(p-lo)/(hi-lo)].join(',')).join(' ');
    const prediction=data.rate==null?t('watch.need'):data.days==null?t('watch.steady'):t('watch.days',{n:data.days});
    return `<div class="report-top"><h2>${t('home.snapshot')}</h2><small>${new Date(data.at).toLocaleString(lang)}</small></div>
      <div class="report-numbers">${summary.map(([label,v])=>`<div>${t(label)}<b>${v}</b></div>`).join('')}</div>
      <div class="report-top"><b>${t('trend.title')}</b><span>${t('watch.forecast')} · ${prediction}</span></div>
      ${pts.length<2?`<p>${t('summary.collect')}</p>`:`<svg viewBox="0 0 600 90" width="100%" role="img" aria-label="${t('trend.title')}">
        <polyline fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" points="${line}"/></svg>
        <small>${value(lo)} – ${value(hi)}</small>`}
      <table><thead><tr><th>${t('summary.category')}</th><th>${t('summary.measured')}</th><th>${t('summary.estimate')}</th></tr></thead>
      <tbody>${data.rows.map(r=>`<tr><td>${t('nav.'+r.id)}${r.internal?' · '+t('review.internal',{size:bytes(r.internal)}):''}</td><td>${r.ready?value(r.measured):'—'}</td><td>${r.ready?value(r.value):t('home.partial')}</td></tr>`).join('')}</tbody></table>
      <p>${t('review.explain')}</p>
      ${data.events?.length?`<details><summary>${t('review.events')}</summary>${data.events.map(e=>`<p>${new Date(e.at).toLocaleString(lang)} · ${e.old?t('review.old'):e.pending?t('review.pending',{size:bytes(e.pending)}):t('review.processed',{size:bytes(e.bytes)})}</p>`).join('')}</details>`:''}
      <p>${t('summary.runs')} · ${data.runs}　/　${t('home.privacy')}</p>`;
  }
  return {sources,recommendations,report,content,amounts,processed};
})();
if (typeof module!=='undefined') module.exports=overviewData;
