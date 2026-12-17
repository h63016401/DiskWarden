'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const fs=process.versions.electron?require('original-fs'):require('node:fs');
const {exe}=require('./native');

// One pipe per walk isolates progress, flow control and cancellation. An
// unsupported helper can fall back before the protocol handshake only.
function walk(root,top,cancel,onProgress){
  if(process.platform!=='win32'||!fs.existsSync(exe)||!(/^[A-Za-z]:\\/.test(root))) return null;
  return new Promise((resolve,reject)=>{
    const child=spawn(exe,['--walk'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    let ready=false,result=false,buffer='',closed=false,paused=false,last=Date.now();
    const timer=setInterval(()=>{
      if(cancel.cancelled) return done({cancelled:true});
      if(paused!==!!cancel.paused){
        paused=!!cancel.paused;
        child.stdin.write(paused?'pause\n':'resume\n');
      }
      if(paused) last=Date.now();
      if(Date.now()-last>(ready?120000:8000)) done(null,Error('Native scan timed out'));
    },40);
    function done(value,error){
      if(closed)return;
      closed=true;clearInterval(timer);
      child.stdin.destroy();
      if(child.exitCode===null) child.kill();
      if(cancel.cancelled)resolve({cancelled:true});
      else if(error&&ready) reject(error);
      else resolve(value);
    }
    child.on('error',e=>done(null,e));
    child.stdin.on('error',e=>done(null,e));
    child.stdout.on('error',e=>done(null,e));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      if(closed)return;
      last=Date.now();
      buffer+=chunk;
      if(buffer.length>192*1024*1024) return done(null,Error('Analysis result too large'));
      if(result)return;
      try{
        let i;
        while((i=buffer.indexOf('\n'))>=0){
          const line=buffer.slice(0,i);
          buffer=buffer.slice(i+1);
          if(!ready){
            if(line!=='ready:2') return done(null);
            ready=true;
          }else if(line==='result'){result=true;break;}
          else if(line.startsWith('error:')) return done(null,Error('Native scan incomplete'));
          else if(!cancel.paused && !cancel.cancelled) onProgress?.(JSON.parse(line));
          if(cancel.cancelled)return done({cancelled:true});
        }
      }catch(e){done(null,e);}
    });
    child.once('close',code=>{
      if(closed)return;
      if(code!==0||!result)return done(null,Error('Native scan interrupted'));
      try{done(JSON.parse(buffer));}catch(e){done(null,e);}
    });
    child.stdin.write(JSON.stringify({v:2,op:'walk',path:root,top})+'\n');
  });
}
async function hydrate(data,root,stamp,projectKind,extKind,cancel,start){
  if(data.cancelled||cancel.cancelled) return {stats:{cancelled:true,engine:'rust',files:0,dirs:0,bytes:0}};
  if(data.root?.path!==root||!Array.isArray(data.root.children)||!Array.isArray(data.projects)||
     !Array.isArray(data.sizeGroups)||!Array.isArray(data.largest)||!Array.isArray(data.types)) throw Error('Invalid scan result');
  const within=p=>{
    const rel=path.relative(root,p);
    return !!rel&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel)&&path.resolve(p)===p;
  };
  for(const [size,paths] of data.sizeGroups) if(!Number.isSafeInteger(size)||size<1048576||!paths.every(within))throw Error('Invalid candidates');
  const entries=data.largest.concat(data.projects);
  for(let i=0;i<entries.length;i+=24){
    if(cancel.paused)await cancel.ready();
    if(cancel.cancelled)return {stats:{cancelled:true,engine:'rust'}};
    await Promise.all(entries.slice(i,i+24).map(async row=>{
      if(!within(row.path)) throw Error('Invalid scan path');
      const st=await fs.promises.lstat(row.path,{bigint:true}).catch(()=>null);
      row.stamp='';
      if(!st || !st.ino || st.isSymbolicLink()){row.protected=true;return;}
      if(row.kind){
        if(!st.isDirectory()||path.dirname(row.path)!==row.project){row.protected=true;return;}
        const names=new Set();
        if(path.basename(row.path)==='target'){
          for(const f of ['Cargo.toml','pom.xml']){
            if((await fs.promises.lstat(path.join(row.project,f)).catch(()=>null))?.isFile())names.add(f);
          }
        }
        if(projectKind(path.basename(row.path),names)!==row.kind){row.protected=true;return;}
        row.stamp=[st.dev,st.ino,st.mtimeNs].join(':');
        row.mtime=Math.max(row.mtime,Number(st.mtimeMs));
      }else if(st.isFile() && (st.nlink>1n)===row.linked && Number(st.size)===row.size && Number(st.mtimeMs)===row.mtime && (!row.protected||row.linked)){
        row.stamp=stamp(st);
      }else row.protected=true;
    }));
  }
  const extensions=data.types.slice(0,40).map(([ext,size,count])=>({ext,size,count,kind:extKind.get(ext)||'other'}));
  if(data.types.length>40){
    const rest=data.types.slice(40);
    extensions.push({ext:null,kind:'rest',size:rest.reduce((n,e)=>n+e[1],0),count:rest.reduce((n,e)=>n+e[2],0),kinds:rest.length});
  }
  return {root:data.root,largest:data.largest,sizeGroups:data.sizeGroups,projects:data.projects,extensions,
    stats:{engine:'rust',files:data.root.files,dirs:data.dirs,bytes:data.root.size,ms:Date.now()-start,cancelled:cancel.cancelled}};
}
module.exports={walk,hydrate};
