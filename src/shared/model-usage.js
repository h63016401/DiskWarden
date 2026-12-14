'use strict';
const modelUsage=(()=>{
  function simulate(store,selection){
    const versions=store.versions||[],selected=new Set([...selection].filter(i=>versions[i]));
    const uncertain=!!(store.partial || !store.usage || store.usage.uncertain);
    let total=0,retained=0,exclusive=0;
    for(const i of selected) total+=versions[i].total;
    const shared=[];
    for(const g of store.usage?.groups||[]){
      if(!g.owners.some(i=>selected.has(i))) continue;
      const remaining=g.owners.filter(i=>!selected.has(i)).map(i=>versions[i].name);
      if(remaining.length || g.hidden) retained+=g.size;
      else exclusive+=g.size;
      if(g.owners.length+g.hidden>1) shared.push({...g,remaining});
    }
    return {total,retained,estimate:uncertain?null:exclusive,shared:shared.sort((a,b)=>b.size-a.size)};
  }
  function status(file,now=Date.now()){
    if(!Number.isFinite(file.modified)||file.modified<=0||file.modified>now) return 'unknown';
    return now-file.modified>=7*86400000?'idle':'active';
  }
  function breakdown(items){
    const rows=new Map();
    for(const i of items){
      const group=({log:'logs',sqlite:'logs',model:'models',worktree:'trees',history:'history',snapshot:'history'})[i.kind]||'other';
      const tool=i.kind==='worktree' && /[\\/]\.codex[\\/]worktrees[\\/]/i.test(i.path)?'Codex':i.tool;
      if(!rows.has(tool)) rows.set(tool,{name:tool,total:0,partial:false});
      const row=rows.get(tool);
      row[group]=(row[group]||0)+i.size;
      row.total+=i.size;
      row.partial ||= i.partial;
    }
    return [...rows.values()].sort((a,b)=>b.total-a.total);
  }
  return {simulate,status,breakdown};
})();
if(typeof module!=='undefined') module.exports=modelUsage;
