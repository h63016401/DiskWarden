'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

// Only join references to files independently measured in this scan. A manifest
// or a snapshot link must never direct the scanner to open an arbitrary target.
function createIndex(tool, root) {
  const blobs = new Map(), versions = new Map();
  const windows = process.platform === 'win32';
  const norm = p => windows ? p.toLowerCase() : p;
  const hf = /^((?:models|datasets)--[^/]+)\/snapshots\/([^/]+)\/.+/;
  const rel = p => path.relative(root,p).split(path.sep).join('/');
  function version(name) {
    if (!versions.has(name)) versions.set(name,{ name, refs:new Set(), incomplete:false });
    return versions.get(name);
  }
  async function link(p) {
    if (tool !== 'Hugging Face') return;
    const match = hf.exec(rel(p));
    if (!match) return;
    const v = version(match[1]+'/'+match[2]);
    try {
      const to = rel(path.resolve(path.dirname(p),await fs.readlink(p)));
      if (to.startsWith(match[1]+'/blobs/') && !to.slice(match[1].length+7).includes('/')) v.refs.add(norm(to));
      else v.incomplete = true;
    } catch { v.incomplete = true; }
  }
  async function file(p,id,size) {
    const key = rel(p);
    if (tool === 'Hugging Face') {
      const match = hf.exec(key);
      if (match) version(match[1]+'/'+match[2]).refs.add(norm(key));
      else if (!/^[^/]+\/blobs\/[^/]+$/.test(key)) return;
    } else if (tool === 'Ollama') {
      if (key.startsWith('manifests/')) {
        const parts = key.split('/');
        const v = version(parts.slice(1,-1).join('/')+':'+parts.at(-1));
        if (size > 524288) { v.incomplete=true; return; }
        try {
          const manifest = JSON.parse(await fs.readFile(p,'utf8'));
          for (const layer of [manifest.config,...manifest.layers]) {
            const digest = layer?.digest;
            if (typeof digest === 'string' && /^sha256:[a-f0-9]{64}$/i.test(digest)) {
              v.refs.add('blobs/'+digest.toLowerCase().replace(':','-'));
            } else v.incomplete = true;
          }
        } catch { v.incomplete=true; }
        return;
      }
      if (!key.startsWith('blobs/')) return;
    } else return;
    blobs.set(norm(key),{id,size});
  }
  function results() {
    const counts = new Map();
    for (const v of versions.values()) {
      v.files = new Map();
      for (const ref of v.refs) {
        const b = blobs.get(ref);
        if (!b) v.incomplete=true;
        else v.files.set(b.id,b.size);
      }
      for (const id of v.files.keys()) counts.set(id,(counts.get(id)||0)+1);
    }
    const shared = new Map();
    const rows = Array.from(versions.values(),v=>{
      let total=0, common=0;
      for (const [id,size] of v.files) {
        total+=size;
        if (counts.get(id)>1) { common+=size; shared.set(id,size); }
      }
      return {name:v.name,total,common,incomplete:v.incomplete};
    }).sort((a,b)=>b.total-a.total || a.name.localeCompare(b.name));
    return { versions:rows.slice(0,100), versionCount:rows.length,
      sharedBytes:[...shared.values()].reduce((a,b)=>a+b,0) };
  }
  return {link,file,results};
}
module.exports={createIndex};
