'use strict';
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const web=path.join(root,'desktop','web');
const renderer=path.join(root,'src','renderer');
const read=file=>fs.readFileSync(file,'utf8').replace(/\r/g,'');
const write=(f,data)=>{
  const to=path.join(web,f);
  if(!fs.existsSync(to)||read(to)!==data)fs.writeFileSync(to,data,'utf8');
};
fs.mkdirSync(web,{recursive:true});
fs.mkdirSync(path.join(root,'desktop','icons'),{recursive:true});
fs.copyFileSync(path.join(root,'build/icon.ico'),path.join(root,'desktop/icons/icon.ico'));
const html=read(path.join(renderer,'index.html'));
const extract=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);if(i<0||j<0)throw Error('Missing shared view '+a);return s.slice(i,j);};
const view=extract(html,'<section class="view" id="view-analyze">','<!-- ===================== SETTINGS').replace('class="view"','class="view on"');
const dialogs=extract(html,'<dialog class="home-modal snap-dialog" id="driveChoice"','<dialog class="home-modal" id="adviceList"');
const template=read(path.join(root,'desktop/ui/index.html'));
let page=template.replace('<!-- ANALYSIS -->',view).replace('<!-- DIALOGS -->',dialogs);
for(const file of ['app.css','analyze.css','motion.css','desktop.css','home.css','analyze.js','sunburst.js']){
  write(file,read(path.join(renderer,file)).replaceAll('../../assets/','assets/'));
}
for(const file of ['preview.js','preview.css'])write(file,read(path.join(root,'desktop/ui',file)));
fs.cpSync(path.join(root,'assets/ui'),path.join(web,'assets/ui'),{recursive:true});
fs.copyFileSync(path.join(root,'assets/icon.svg'),path.join(web,'assets/icon.svg'));
const {CATALOGUES}=require('../src/shared/i18n');
const subset=Object.fromEntries(Object.entries(CATALOGUES).map(([lang,strings])=>[lang,
  Object.fromEntries(Object.entries(strings).filter(([key])=>
    /^(an|map|snap|devtools|repair|btn|apps|item)\./.test(key)||page.includes('"'+key+'"')))]));
const source=read(path.join(root,'src/main/analyzer.js'));
const diff=extract(source,'function diffTrees','function prune');
const kinds=extract(source,'const EXT_KIND','/** Cancellation token');
write('shared.js','const translations='+JSON.stringify(subset)+';\n'+kinds+'\n'+diff);
// Keep the first paint independent of ten separate WebView2 resource
// requests. Keep scripts separate from markup and preserve the CSP.
const scripts=[];
page=page.replace(/<link rel="stylesheet" href="([\w.-]+)">/g,(_,name)=>
  '<style>'+read(path.join(web,name))+'</style>');
page=page.replace(/<script src="([\w.-]+)"><\/script>/g,(_,name)=>{
  scripts.push(read(path.join(web,name)));
  return '';
});
write('bundle.js',scripts.join('\n;\n'));
write('index.html',page.replace('</title>','</title><script defer src="bundle.js"></script>').replace('src="assets/icon.svg"','src="data:image/svg+xml;base64,'+fs.readFileSync(path.join(web,'assets/icon.svg')).toString('base64')+'"'));
