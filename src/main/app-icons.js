'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');

// Registry DisplayIcon can include a signed resource index. Keep all paths in
// the main process. The Windows reader accepts local, non-redirected files only.
function iconPath(value) {
  if (typeof value!=='string') return;
  // MSI also stores icon resources with extensionless names under a product GUID.
  if (/^[a-z]:\\Windows\\Installer\\\{[0-9a-f-]{36}\}\\[\w-]+$/i.test(value)) return {file:value,index:0};
  const match=/^\s*@?"?([^"\r\n]+?\.(?:exe|dll|ico))"?\s*(?:,\s*(-?\d{1,9}))?\s*$/i.exec(value);
  if (!match) return;
  const file=match[1].replace(/%(\w+)%/g,(_,k)=>process.env[k] || '%');
  if (!/^[A-Za-z]:\\[^%:*?<>|]+$/.test(file) || /(^|[\\/])\.\.?([\\/]|$)/.test(file)) return;
  return {file,index:Number(match[2]||0)};
}

async function iconsFor(apps,reader,physical) {
  const request=[];
  for (const [id,{raw,info}] of apps) {
    const files=[];
    const registered=iconPath(raw?.icon);
    if (registered) files.push(registered);
    if (info.dir && (info.dedicated || info.method==='exe' || !registered && info.iconDir)) {
      // A non-dedicated folder requires an exact match on the EXE name.
      try {
        await physical(info.dir);
        const entries=(await fs.readdir(info.dir,{withFileTypes:true})).filter(e=>
          e.isFile() && /\.exe$/i.test(e.name) && !/^(unins|update|setup|crash|helper)/i.test(e.name));
        const simplify=name=>name.replace(/[\s._-]/g,'').toLowerCase();
        const match=entries.find(e=>simplify(e.name.slice(0,-4))===simplify(info.folder));
        const main=match || (info.dedicated && entries.length===1 && entries[0]);
        if (main) files.push({file:path.join(info.dir,main.name),index:0});
      } catch { /* a missing install folder may still have a registered icon */ }
    }
    if (files.length) request.push({id,files});
  }
  if (!request.length) return {};
  const icons=await reader(request);
  return Object.fromEntries(request.filter(x=>/^iVBORw0KGgo[A-Za-z0-9+/=]{1,50000}$/.test(icons[x.id]))
    .map(x=>[x.id,'data:image/png;base64,'+icons[x.id]]));
}
module.exports={iconsFor,iconPath};
