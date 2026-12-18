'use strict';
// Sunburst renderer — plain SVG, no chart library.
//
// A dependency would be ~50 KB to draw arcs we can describe in one path
// command, and the interaction we actually need (drill down, breadcrumb back,
// hover readout) is the part a generic library makes harder, not easier.
//
// Geometry note: an SVG arc needs the large-arc flag once a slice passes a
// half turn, and a slice that reaches a full turn cannot be drawn as an arc at
// all — start and end land on the same point and the path collapses. A single
// child holding 100% of its parent is completely normal in a filesystem
// (one folder, one subfolder), so that case is drawn as a ring instead.

const TAU = Math.PI * 2;

/** Ring colours: one accent hue, walked around the wheel just enough to
 *  separate neighbours without turning into a rainbow.
 *
 *  Lightness runs in opposite directions per theme. On dark the rings start
 *  mid and climb toward light as they go outward; on light they start deeper
 *  and stay below the background, or the outer rings wash out into the page. */
const HUES = [218, 171, 250, 199, 34, 274, 152, 329];

function isLight() {
  // Guarded all the way down: verify-sunburst.cjs runs this under plain Node
  // with a stub document that has no documentElement, so checking only for
  // `document` is not enough.
  return typeof document !== 'undefined'
    && !!document.documentElement
    && document.documentElement.getAttribute('data-theme') === 'light';
}

/** The page colour behind the chart, read live so segment gaps always match
 *  the actual background rather than a colour named at write time. */
function canvasColor() {
  if (typeof document === 'undefined' || !document.documentElement) return '#0b0c0f';
  if (typeof getComputedStyle !== 'function') return '#0b0c0f';
  if (typeof window!=='undefined' && window.dw?.readOnly) return 'var(--canvas)';
  const v = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim();
  return v || '#0b0c0f';
}

function segColor(depth, index, dim) {
  const h = HUES[index % HUES.length];
  const light = isLight();
  if (light) {
    // Lower saturation than dark mode on purpose. Fully saturated magenta and
    // teal on white read as a toy chart; against a dark field the same values
    // look normal because everything around them is dim.
    const s = dim ? 10 : Math.max(24, 42 - depth * 5);
    const l = Math.max(40, 60 - depth * 6);
    return `hsl(${h} ${s}% ${l}%)`;
  }
  const s = dim ? 12 : Math.max(26, 52 - depth * 7);
  const l = Math.min(74, 46 + depth * 7);
  return `hsl(${h} ${s}% ${l}%)`;
}

function polar(cx, cy, r, angle) {
  return [cx + r * Math.cos(angle - Math.PI / 2), cy + r * Math.sin(angle - Math.PI / 2)];
}

/** Annular sector path. Returns null when the slice is too thin to see. */
function arcPath(cx, cy, r0, r1, a0, a1) {
  const sweep = a1 - a0;
  if (sweep <= 0.0008) return null;

  // A full turn cannot be expressed as an arc — both ends coincide. Draw the
  // ring as two half circles instead.
  if (sweep >= TAU - 0.0001) {
    return (
      `M ${cx} ${cy - r1} A ${r1} ${r1} 0 1 1 ${cx - 0.01} ${cy - r1} Z ` +
      `M ${cx} ${cy - r0} A ${r0} ${r0} 0 1 0 ${cx - 0.01} ${cy - r0} Z`
    );
  }

  const large = sweep > Math.PI ? 1 : 0;
  const [x0, y0] = polar(cx, cy, r1, a0);
  const [x1, y1] = polar(cx, cy, r1, a1);
  const [x2, y2] = polar(cx, cy, r0, a1);
  const [x3, y3] = polar(cx, cy, r0, a0);
  return (
    `M ${x0.toFixed(2)} ${y0.toFixed(2)} ` +
    `A ${r1} ${r1} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} ` +
    `L ${x2.toFixed(2)} ${y2.toFixed(2)} ` +
    `A ${r0} ${r0} 0 ${large} 0 ${x3.toFixed(2)} ${y3.toFixed(2)} Z`
  );
}

/**
 * Build the sunburst SVG.
 *
 * @param {object} node   tree node {name, path, size, children}
 * @param {object} opts   {size, rings, onSelect, onHover, fmt}
 * @returns {SVGElement}
 */
function renderSunburst(node, opts = {}) {
  const S = opts.size ?? 420;
  const rings = opts.rings ?? 3;
  const fmt = opts.fmt ?? ((n) => String(n));
  const cx = S / 2;
  const cy = S / 2;
  const hole = S * 0.19; // centre stays free for the readout
  const ringW = (S / 2 - hole - 6) / rings;

  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${S} ${S}`);
  svg.setAttribute('width', String(S));
  svg.setAttribute('height', String(S));
  svg.classList.add('sun-svg');

  const g = document.createElementNS(NS, 'g');
  svg.appendChild(g);

  let i = 0;
  const total = node.size || 1;

  // Walk breadth-first so segments are emitted ring by ring — the stagger
  // delay then reads as the chart growing outward.
  const queue = [{ n: node, depth: 0, a0: 0, a1: TAU }];
  while (queue.length) {
    const { n, depth, a0, a1 } = queue.shift();
    if (depth >= rings) continue;

    const kids = (n.children || []).filter((c) => c.size > 0);
    if (!kids.length) continue;

    // Children rarely sum to the parent: a folder holds loose files too. Scale
    // by the parent's own size so the gap shows up as an unfilled wedge, which
    // is honest — that space really is "files directly here".
    const span = a1 - a0;
    let cursor = a0;

    for (const c of kids) {
      const frac = c.size / (n.size || 1);
      const ca1 = cursor + span * frac;
      const r0 = hole + depth * ringW;
      const r1 = r0 + ringW - 1.5;
      const d = arcPath(cx, cy, r0, r1, cursor, ca1);

      if (d) {
        const p = document.createElementNS(NS, 'path');
        p.setAttribute('d', d);
        p.setAttribute('fill', segColor(depth, i, false));
        // Read the real canvas colour instead of naming one: the gap between
        // segments has to be the page behind them, whatever theme is on.
        p.setAttribute('stroke', canvasColor());
        p.setAttribute('stroke-width', '1');
        p.classList.add('sun-seg', 'entering');
        p.style.setProperty('--i', String(Math.min(i, 40)));
        p.dataset.path = c.path;
        p.dataset.name = c.name;
        p.dataset.size = String(c.size);
        p.dataset.pct = ((c.size / total) * 100).toFixed(1);
        // `more` marks children the main process has but has not sent yet.
        p.dataset.hasKids = String(!!(c.more || (c.children && c.children.length)));

        const title = document.createElementNS(NS, 'title');
        title.textContent = `${c.name} — ${fmt(c.size)}`;
        p.appendChild(title);

        g.appendChild(p);
        i += 1;
      }

      queue.push({ n: c, depth: depth + 1, a0: cursor, a1: ca1 });
      cursor = ca1;
    }
  }

  return svg;
}

// The renderer has no Node access (contextIsolation), so this is a plain
// global script rather than a module.
// Split by cumulative bytes on the long edge. Include unexpanded bytes so
// small visible children never appear to occupy an entire directory.
function renderTree(root,other,fmt) {
  const make=tag=>document.createElementNS('http://www.w3.org/2000/svg',tag);
  const svg=make('svg');
  svg.setAttribute('viewBox','0 0 344 344');
  svg.classList.add('sun-svg');
  const parts=(root.children||[]).slice(0,60).map((c,i)=>({...c,index:i})).filter(c=>c.size>0);
  const tail=root.size-parts.reduce((n,c)=>n+c.size,0);
  if (tail>0) parts.push({name:other,size:tail});
  function layout(nodes,x,y,w,h) {
    if (!nodes.length) return;
    if (nodes.length>1) {
      const sum=nodes.reduce((n,c)=>n+c.size,0);
      let n=1, size=nodes[0].size;
      while (n<nodes.length-1 && size<sum/2) size+=nodes[n++].size;
      const dx=w>=h?w*size/sum:0, dy=w<h?h*size/sum:0;
      layout(nodes.slice(0,n),x,y,dx||w,dy||h);
      layout(nodes.slice(n),x+dx,y+dy,w-dx,h-dy);
      return;
    }
    const c=nodes[0], box=make('rect');
    for (const [k,v] of Object.entries({x,y,width:w,height:h,rx:3,stroke:canvasColor(),
      fill:c.path?segColor(0,c.index,false):'var(--line2)'})) box.setAttribute(k,v);
    box.classList.add('sun-seg','entering');
    Object.assign(box.dataset,{name:c.name,size:c.size,path:c.path||'',pct:(c.size*100/root.size).toFixed(1)});
    const title=make('title');
    title.textContent=c.name+' · '+fmt(c.size);
    box.appendChild(title);
    svg.appendChild(box);
    if (w>58 && h>34) {
      const label=make('text');
      label.setAttribute('x',x+6);
      label.setAttribute('y',y+18);
      label.setAttribute('pointer-events','none');
      label.setAttribute('font-size',11);
      label.setAttribute('fill','var(--canvas)');
      const max=Math.floor((w-12)/11);
      label.textContent=c.name.length>max ? c.name.slice(0,max-1)+'…' : c.name;
      svg.appendChild(label);
    }
  }
  layout(parts,0,0,344,344);
  return svg;
}
window.Sunburst = { renderSunburst, renderTree, segColor, arcPath };
