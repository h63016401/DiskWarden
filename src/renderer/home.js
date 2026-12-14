'use strict';
const homeView=(()=>{
  let choices=[],index=0,hits=[],cursor=0,apps=[];
  const title=(group,item)=>group==='ai'?item.tool+' · '+item.path.split(/[\\/]/).pop():itemName(item);
  function jump({group,item}){
    selectView(group);
    if (group==='ai') return aiView.focusItem(item.id);
    const row=[...$('list').querySelectorAll('[data-id]')].find(r=>r.dataset.id===item.id);
    if (row) {
      row.focus({preventScroll:true});
      row.scrollIntoView({block:'center'});
      row.classList.add('jump-target');
      setTimeout(()=>row.classList.remove('jump-target'),1700);
    }
  }
  function render(scan,ai) {
    $('timeLeft').textContent=storageView.prediction(scan?.forecast);
    $('reportOpen').disabled=!scan;
    choices=overviewData.recommendations(scan,ai,state.settings);
    if(index>=choices.length) index=0;
    advice();
  }
  function advice(){
    const choice=choices[index];
    $('adviceJump').disabled=!choice;
    $('allAdvice').textContent=t('review.all')+' · '+choices.length;
    $('allAdvice').disabled=!choice;
    $('adviceNext').setAttribute('aria-label',t('review.next',{n:index+1,total:choices.length}));
    $('adviceNext').hidden=choices.length<2;
    $('adviceNext').innerHTML=(index+1)+' / '+choices.length+desktop.glyph('chevron-right');
    $('adviceJump').innerHTML=choice?`<span>${esc(title(choice.group,choice.item))}</span>
      <strong>${esc(choice.group==='docker'?t('review.max',{size:bytes(choice.size)}):bytes(choice.size))}</strong><span>${esc(t('home.jumpto'))} ↗</span>`:esc(t('home.noAdvice'));
  }
  function find(){
    const input=$('findInput');
    const query=input.value.trim().normalize('NFKC').toLowerCase();
    const terms=query.split(/\s+/);
    const results=[];
    function add(name,sub,icon,action,keywords=''){
      const full=[name,sub,keywords].join(' ').normalize('NFKC').toLowerCase();
      if (terms.every(k=>full.includes(k))) results.push({name,sub,icon,action,rank:full.startsWith(query)?0:1});
    }
    const pages={overview:'layout-dashboard',ai:'sparkles',docker:'container',windows:'panels-top-left',
      dev:'code-xml',apps:'package',analyze:'chart-pie',history:'activity',settings:'settings2'};
    for (const [id,icon] of Object.entries(pages)) add(t('nav.'+id),'DiskWarden',icon,()=>selectView(id),id);
    if (state.scan) add(t('home.snapshot'),t('home.report'),'files',report,'report HTML');
    add(t('home.personal'),t('nav.overview'),'settings2',preferences,'recommendations');
    add(t('watch.title'),t('nav.history'),'folder',()=>selectView('history'),'OneDrive');
    add(t('devtools.updates'),t('nav.dev'),'package',()=>selectView('dev'),'WinGet');
    if(query){
      for(const item of state.scan?.items||[]){
        const group=item.group==='vhdx'?'docker':item.group;
        add(itemName(item),t('nav.'+group)+' · '+bytes(item.size),pages[group],()=>jump({group,item}),item.id);
      }
      for(const item of aiView.data()?.items||[]){
        add(title('ai',item),t('ai.'+item.group)+' · '+bytes(item.size),'sparkles',()=>jump({group:'ai',item}),
          [item.kind,...(item.versions||[]).map(v=>v.name)].join(' '));
      }
      for(const app of apps) add(app.name,t('nav.apps')+' · '+(app.publisher||''),'package',()=>{
        selectView('apps');appsView.focusApp(app);
      },app.version);
    }
    hits=results.sort((a,b)=>a.rank-b.rank).slice(0,100);
    cursor=0;
    $('findList').innerHTML=hits.map((h,i)=>`<button tabindex="-1" role="option" aria-selected="${!i}" id="find-${i}" data-hit="${i}">
      ${desktop.glyph(h.icon)}<span>${esc(h.name)}</span><small>${esc(h.sub)}</small>${desktop.glyph('chevron-right')}</button>`).join('')||
      `<p class="empty">${esc(t('home.none'))}</p>`;
    $('findList').scrollTop=0;
    if(hits.length) input.setAttribute('aria-activedescendant','find-0');
    else input.removeAttribute('aria-activedescendant');
  }
  function activate(i){
    if(!hits[i]) return;
    const {action}=hits[i];
    $('finder').close();
    action();
  }
  async function open(){
    if(document.querySelector('dialog[open]') || document.querySelector('.shell').inert) return;
    const input=$('findInput');
    input.value='';
    input.placeholder=t('home.query');
    input.setAttribute('aria-label',input.placeholder);
    apps=[];
    find();
    $('finder').showModal();
    input.focus();
    apps=await appsView.index();
    if ($('finder').open && input.value) find();
  }
  async function report(){
    if($('reportOpen').disabled) return;
    try{
      const data=await window.dw.reportPreview();
      if (!data) throw Error('scan');
      $('reportPreview').innerHTML=overviewData.content(data,t,bytes,state.lang);
      $('reportMessage').textContent='';
      $('reportDialog').showModal();
    } catch {showBanner(t('home.failed'));}
  }
  function preferences(){
    $('priority').value=state.settings.homePriority || 'largest';
    $('minimum').value=String(state.settings.homeMinimum||0);
    $('homeOptions').showModal();
  }
  function wire(){
    $('searchOpen').onclick=open;
    document.addEventListener('keydown',e=>{
      if (e.ctrlKey && e.key.toLowerCase()==='k' && !e.isComposing){ e.preventDefault();open(); }
    });
    $('findInput').oninput=find;
    $('findInput').onkeydown=e=>{
      if (e.isComposing) return;
      if (e.key==='Escape'){e.preventDefault();$('finder').close();return;}
      if (e.key==='Enter'){e.preventDefault();activate(cursor);return;}
      if(!hits.length || !['ArrowDown','ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      $('find-'+cursor).setAttribute('aria-selected','false');
      cursor=(cursor+(e.key==='ArrowDown'?1:-1)+hits.length)%hits.length;
      const next=$('find-'+cursor);
      next.setAttribute('aria-selected','true');
      $('findInput').setAttribute('aria-activedescendant',next.id);
      next.scrollIntoView({block:'nearest'});
    };
    $('findList').onclick=e=>{
      const b=e.target.closest('[data-hit]');
      if (b) activate(Number(b.dataset.hit));
    };
    $('reportOpen').onclick=report;
    $('reportSave').onclick=async()=>{
      $('reportSave').disabled=true;
      try { $('reportMessage').textContent=await window.dw.saveReport()?t('home.saved'):''; }
      catch { $('reportMessage').textContent=t('home.failed'); }
      finally { $('reportSave').disabled=false; }
    };
    $('preferencesOpen').onclick=preferences;
    $('prefForm').onsubmit=async e=>{
      e.preventDefault();
      try {
        state.settings=await window.dw.setSettings({homePriority:$('priority').value,homeMinimum:Number($('minimum').value)});
        index=0;
        render(state.scan,aiView.data());
      } catch {showBanner(t('home.failed'));}
      $('homeOptions').close();
    };
    $('allAdvice').onclick=()=>{
      const rows=choices.slice();
      $('adviceRows').innerHTML=rows.map((c,i)=>`<button data-index="${i}"><span>${esc(title(c.group,c.item))}<small>${esc(t('nav.'+c.group))} · ${esc(c.group==='docker'?developerView.policyText():t('review.rebuild'))}</small></span><b>${bytes(c.size)}</b></button>`).join('');
      $('adviceRows').onclick=e=>{
        const b=e.target.closest('[data-index]');
        if(b){$('adviceList').close();jump(rows[Number(b.dataset.index)]);}
      };
      $('adviceList').showModal();
    };
    $('adviceNext').onclick=()=>{
      if(!choices.length) return;
      index=(index+1)%choices.length;
      advice();
    };
    $('adviceJump').onclick=()=>{if(choices[index]) jump(choices[index]);};
    document.querySelectorAll('.home-modal [data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
  }
  return {wire,render};
})();
