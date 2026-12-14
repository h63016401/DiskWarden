'use strict';
const storageView=(()=>{
  let folders=[],clouds=null,working=false,error=false;
  const when=at=>new Date(at).toLocaleDateString(state.lang);
  const delta=n=>(n<0?'−':n>0?'+':'')+bytes(Math.abs(n));
  const button=(action,label,i='')=>`<button type="button" class="btn ghost small" data-watch="${action}" data-index="${i}"
    ${working || (action==='add' && folders.length>=8)?'disabled':''}>${esc(t('watch.'+label))}</button>`;
  function paint(){
    const body=$('watchBody');
    body.innerHTML=`<div class="section-heading"><h2>${esc(t('watch.title'))}</h2>
      <div>${folders.length?button('refresh','refresh'):''} ${button('add','add')}</div></div>
      <p>${esc(t('watch.hint'))}</p>`+
      folders.map((f,i)=>`<div class="watch-line">
        <div><strong>${esc(f.path)}</strong><small>${f.at?when(f.at):'—'}</small></div>
        <b>${f.size==null?'—':bytes(f.size)}</b>
        <div>${f.partial?esc(t('watch.partial')):f.delta==null?'—':delta(f.delta)}
          <small>${f.since?esc(t('watch.since',{date:when(f.since)})):''}</small></div>
        ${button('remove','stop',i)}</div>`).join('')+
      `<div class="section-heading cloud-head"><h2>OneDrive</h2>${button('cloud','cloud')}</div>
       <p>${esc(t('watch.explain'))}</p>`+
      (clouds?.map((c,i)=>`<div class="watch-cloud"><div class="section-heading"><b>${esc(c.path)} ${c.partial?'· '+esc(t('watch.partial')):''}</b>
        ${button('open','open',i)}</div><div class="cloud-bar">${['local','pinned','online'].map(k=>`<span style="width:${100*c[k]/(c.size||1)}%"></span>`).join('')}</div>
        <div class="cloud-legend">${['local','pinned','online'].map(k=>`<span>${esc(t('watch.'+k))} <b>${bytes(c[k])}</b></span>`).join('')}</div>
        ${c.children?.length?`<details class="cloud-list"><summary>${esc(t('snap.cloud'))}</summary>
          ${c.children.map(k=>`<button data-local="${esc(c.path+'\\'+k.name)}">${esc(k.name)} <b>${bytes(k.local)}</b></button>`).join('')}</details>`:''}</div>`).join('') ??
        '')+(clouds?.length===0?`<p>${esc(t('watch.none'))}</p>`:'')+
      `<div role="status">${working?esc(t('watch.wait')):error?esc(t('watch.fail')):''}</div>`;
  }
  async function load(action='list',index){
    if (working) return;
    working=true;error=false;
    paint();
    try {
      const result=await window.dw.storageWatch(action,index);
      if(action==='cloud') clouds=result;
      else if(action!=='open') folders=result;
    } catch (err) {
      error=true;
      issues.remember({operation:'watch',reason:'failed',code:issues.category(err),failed:1});
    }
    finally {working=false;paint();}
  }
  function wire(){
    window.dw.onFolders(rows=>{folders=rows;paint();});
    $('watchBody').onclick=e=>{
      const local=e.target.closest('[data-local]');
      if(local) return window.dw.revealPath(local.dataset.local);
      const b=e.target.closest('[data-watch]');
      if(b) load(b.dataset.watch,Number(b.dataset.index));
    };
  }
  function prediction(p){
    return !p?t('watch.need'):p.days==null?t('watch.steady'):t('watch.days',{n:p.days});
  }
  function forecast(p){
    $('watchForecast').innerHTML=`<h2>${esc(t('watch.forecast'))}</h2>
      <strong>${esc(prediction(p))}</strong>
      <span>${p?esc(t('watch.rate',{n:p.samples,size:delta(p.rate)})):''}</span>`;
  }
  return {wire,load,forecast,prediction};
})();
