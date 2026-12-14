'use strict';
const path=require('node:path');
const {run}=require('./util');
const policies={
  all:[],week:['--filter','until=168h'],month:['--filter','until=720h'],keep:['--keep-storage','10GB']
};
const policy=value=>Object.hasOwn(policies,value) && typeof value==='string'?value:'week';
const pruneArgs=(value='all')=>['builder','prune','-a','-f',...policies[policy(value)]];

// WinGet has localized headings and display-width padding. Only accept complete,
// unambiguous ID and version fields in the upgrade table from the winget source.
function parseUpgrades(text) {
  const rows=new Map();
  let table=false;
  for (const line of text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g,'').split(/\r?\n/)) {
    if (/^\s*-{12,}\s*$/.test(line)) {
      if (table) break;
      table=true;
      continue;
    }
    if (!table) continue;
    if (!line.trim()) break;
    const parts=line.trim().match(/^(.+?)\s+([A-Za-z0-9][\w+-]*(?:\.[\w+-]+)+)\s+([a-zA-Z0-9][\w.+~-]*)\s+([a-zA-Z0-9][\w.+~-]*)$/);
    if (!parts) continue;
    const [,name,id,current,available]=parts;
    if (current===available || /diskwarden/i.test(id+' '+name) || !/\d/.test(available)) continue;
    rows.set(id,rows.has(id)?null:{name:name.trim(),id,current,available});
  }
  return [...rows.values()].filter(Boolean);
}

function updateManager({execute=run,now=Date.now,confirm,bin=path.join(process.env.LOCALAPPDATA||'','Microsoft','WindowsApps','winget.exe')}) {
  const options=['--source','winget','--disable-interactivity'];
  let snapshot=[],expiry=0,working=false;
  async function check() {
    const r=await execute(bin,['upgrade',...options],{timeout:90000});
    if (r.failed) {
      if ((r.code>>>0)===0x8a15002b) return [];
      throw Error('winget');
    }
    const rows=parseUpgrades(r.stdout);
    if (!rows.length && /-{12,}/.test(r.stdout)) throw Error('format');
    return rows;
  }
  return async function request(id) {
    if (working) return {status:'busy'};
    working=true;
    try {
      if (id===undefined) {
        snapshot=[];
        snapshot=await check();
        expiry=now()+10*60000;
        return {status:snapshot.length?'ready':'empty',items:snapshot};
      }
      const item=snapshot.find(row=>row.id===id);
      if (!item || now()>=expiry) return {status:'stale'};
      if (!await confirm(item)) return {status:'cancel'};
      snapshot=[];
      const fresh=(await check()).find(row=>row.id===id);
      if (!fresh || fresh.current!==item.current || fresh.available!==item.available || now()>=expiry) return {status:'stale'};
      const result=await execute(bin,['upgrade','--id',item.id,'--exact','--version',item.available,...options],{timeout:1800000});
      return {status:result.failed?'failed':'done'};
    } catch { return {status:'failed'}; }
    finally {working=false;}
  };
}
module.exports={policy,pruneArgs,parseUpgrades,updateManager};
