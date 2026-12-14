'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {diffTrees,prune}=require('./analyzer');

async function volumeId(root){
  const stat=await fs.stat(root,{bigint:true});
  if(!stat.isDirectory()) throw Error('Not a directory');
  return stat.dev?String(stat.dev):null;
}

function project(node,physical){
  return {...node,size:physical?node.allocated:node.size,children:node.children.map(c=>project(c,physical))};
}

function compare(records,from,to,physical=false){
  const a=records.find(r=>r.id===from),b=records.find(r=>r.id===to);
  if(!a || !b || a===b || a.volume!==b.volume || a.root.path!==b.root.path || records.indexOf(a)>=records.indexOf(b)) return null;
  return {...diffTrees(project(a.root,physical),project(b.root,physical),{limit:200}),prevAt:a.at,endAt:b.at};
}

function history(directory,root,volume){
  const key=createHash('sha256').update(JSON.stringify([volume,root.toLowerCase()])).digest('hex');
  const file=path.join(directory,key+'.json');
  let records=[];
  const list=()=>records.map(({id,name,at,root})=>({id,name,at,partial:!!root.partial}));
  async function save(next){
    await fs.mkdir(directory,{recursive:true});
    const staging=file+'.'+randomUUID()+'.tmp';
    await fs.writeFile(staging,JSON.stringify(next),{flag:'wx'});
    await fs.rename(staging,file);
    records=next;
  }
  async function load(){
    try{
      const data=JSON.parse(await fs.readFile(file,'utf8'));
      records=data.filter(r=>r.volume===volume && r.root?.path===root && r.id);
    } catch(e){if(e.code!=='ENOENT') throw e;}
  }
  async function recall(){
    await load();
    const latest=records.at(-1);
    if(!latest) return {ok:false};
    const prev=records.slice(0,-1).findLast(r=>!r.root.partial)||records.at(-2);
    return {ok:true,saved:true,root:latest.root,stats:{bytes:latest.root.size,files:latest.root.files,dirs:0,ms:0},
      snapshots:list(),from:prev?.id,to:latest.id,diff:compare(records,prev?.id,latest.id)};
  }
  async function capture(tree){
    if(!volume || tree.path!==root || tree.unreadable) return {};
    await load();
    const prev=records.findLast(r=>!r.root.partial)||records.at(-1);
    const now={id:randomUUID(),name:'',at:Date.now(),volume,root:prune(tree,2)};
    const next=[...records,now];
    // When scans stay partial, always retain the most recent full baseline.
    if(next.length>12) next.splice(prev===next[0]?1:0,1);
    await save(next);
    return {snapshots:list(),from:prev?.id,to:now.id,diff:compare(records,prev?.id,now.id)};
  }
  async function rename(id,name){
    if(typeof name!=='string'||!records.some(r=>r.id===id)) return;
    await save(records.map(r=>r.id===id?{...r,name:name.trim().slice(0,48)}:r));
    return list();
  }
  return {capture,recall,rename,compare:(a,b,allocated)=>compare(records,a,b,allocated)};
}
module.exports={history,volumeId,compare};
