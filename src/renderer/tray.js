'use strict';
function render(data) {
  const root=document.documentElement;
  root.lang=data.language;
  root.dataset.theme=data.theme;
  root.dataset.motion=data.reduceMotion?'reduce':'auto';
  document.getElementById('free').textContent=data.free;
  document.getElementById('estimate').textContent=data.estimate;
  document.getElementById('fill').style.width=data.used+'%';
  document.querySelector('[data-action="close"]').ariaLabel=data.labels['btn.done'];
  document.querySelectorAll('[data-key]').forEach(el=>{el.textContent=data.labels[el.dataset.key];});
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-action]');
  if (b) window.panel.navigate(b.dataset.action);
});
document.addEventListener('keydown',e=>{if(e.key==='Escape') window.panel.navigate('close');});
window.panel.listen(render);
window.panel.read().then(render);
