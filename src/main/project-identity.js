'use strict';
const {createHash}=require('node:crypto');
// The Rust and Node walks use the same binary digest order. A replaced
// descendant must invalidate review even if size and file count did not change.
function member(p,s){
  return createHash('sha256').update([p,s.dev+':'+s.ino,s.size,s.mtimeMs].join('\0')).digest();
}
function scope(entries){
  const digest=createHash('sha256');
  entries.sort(Buffer.compare);
  for(const entry of entries)digest.update(entry);
  return digest.digest('hex');
}
module.exports={member,scope};
