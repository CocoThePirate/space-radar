// Radial (polar) bar chart in plain SVG. No dependencies.
// Bars radiate from a central storage ring; length encodes size. Each bar is a stack of
// diagnostic buckets (safe → review → keep → unknown, from the inside out).

const NS = 'http://www.w3.org/2000/svg';
export const W = 1300;
export const H = 800;
const CX = W / 2;
const CY = H / 2;
const R0 = 118; // inner radius where bars start
const MAX_LEN = 200; // longest bar
const LABEL_X = R0 + MAX_LEN + 44; // horizontal distance of label column from centre
const ELBOW_X = R0 + MAX_LEN + 26;
const LABEL_GAP = 23;
export const CATS = ['safe', 'review', 'keep', 'unknown'];

export function el(name, attrs = {}, parent) {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) n.setAttribute(k, String(v));
  if (parent) parent.appendChild(n);
  return n;
}

/** Angle 0 = 12 o'clock, increasing clockwise. */
function polar(r, a) {
  return [CX + r * Math.sin(a), CY - r * Math.cos(a)];
}

function fx(n) {
  return Math.round(n * 100) / 100;
}

export function sectorPath(r1, r2, a0, a1) {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = polar(r1, a0);
  const [x1, y1] = polar(r2, a0);
  const [x2, y2] = polar(r2, a1);
  const [x3, y3] = polar(r1, a1);
  return `M${fx(x0)} ${fx(y0)}L${fx(x1)} ${fx(y1)}A${fx(r2)} ${fx(r2)} 0 ${large} 1 ${fx(x2)} ${fx(y2)}L${fx(x3)} ${fx(y3)}A${fx(r1)} ${fx(r1)} 0 ${large} 0 ${fx(x0)} ${fx(y0)}Z`;
}

function truncate(s, n) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/**
 * Relaxes label y-positions on one side so they never overlap (min LABEL_GAP apart),
 * staying within [top, bottom]. Input must be sorted by desired y.
 */
export function relaxLabels(ys, top = 22, bottom = H - 14, gap = LABEL_GAP) {
  const out = ys.slice();
  for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], i ? out[i - 1] + gap : top);
  if (out.length && out[out.length - 1] > bottom) {
    out[out.length - 1] = bottom;
    for (let i = out.length - 2; i >= 0; i--) out[i] = Math.min(out[i], out[i + 1] - gap);
  }
  return out;
}

/**
 * @param {SVGSVGElement} svg
 * @param {object} o
 * @param {{id:number,name:string,value:number,segments:{cat:string,value:number}[],locked:boolean,drillable:boolean}[]} o.items
 * @param {{name:string,size:number,breakdown:Record<string,number>,subtitle:string,canGoUp:boolean}} o.center
 * @param {'linear'|'sqrt'} o.scale
 * @param {(fmt:number)=>string} o.format
 */
export function renderRadial(svg, o) {
  const { items, center, scale, format, selectedId } = o;
  svg.replaceChildren();

  // defs: hatch for unclassified so it never relies on colour alone
  const defs = el('defs', {}, svg);
  const pat = el('pattern', { id: 'hatch-unknown', patternUnits: 'userSpaceOnUse', width: 6, height: 6, patternTransform: 'rotate(45)' }, defs);
  el('rect', { width: 6, height: 6, fill: '#3a4352' }, pat);
  el('rect', { width: 3, height: 6, fill: '#525c70' }, pat);

  const max = items.reduce((m, it) => Math.max(m, it.value), 0) || 1;
  const len = (v) => {
    const f = scale === 'sqrt' ? Math.sqrt(v / max) : v / max;
    return Math.max(3, f * MAX_LEN);
  };

  // Recessive grid with size ticks
  const grid = el('g', { 'aria-hidden': 'true' }, svg);
  for (const f of [0.25, 0.5, 0.75, 1]) {
    const r = R0 + (scale === 'sqrt' ? Math.sqrt(f) : f) * MAX_LEN;
    el('circle', { cx: CX, cy: CY, r, class: 'r-grid' }, grid);
    const t = el('text', { x: CX - 6, y: CY - r - 4, 'text-anchor': 'end', class: 'r-grid-label' }, grid);
    t.textContent = format(max * f);
  }

  // Bars
  const bars = el('g', { class: 'r-bars' }, svg);
  const labels = el('g', { class: 'r-labels' }, bars);
  const n = items.length;
  const band = (2 * Math.PI) / Math.max(n, 1);
  const barAngle = Math.min(band * 0.78, 0.32);
  const barEls = new Map();
  const labelEls = new Map();
  const anchors = [];

  items.forEach((it, i) => {
    const mid = i * band + band / 2;
    const a0 = mid - barAngle / 2;
    const a1 = mid + barAngle / 2;
    const L = len(it.value);
    const g = el('g', {
      class: `r-bar${it.drillable ? '' : ' is-leaf'}${it.id === selectedId ? ' is-selected' : ''}`,
      tabindex: 0,
      role: 'button',
      'aria-label': `${it.name}, ${format(it.value)}${it.drillable ? ', open folder' : ''}`,
      'data-id': it.id,
    }, bars);
    // generous hit target: full band, at least 46px deep
    el('path', { class: 'hit', d: sectorPath(R0 - 6, R0 + Math.max(L + 10, 46), mid - band / 2, mid + band / 2) }, g);
    let r = R0;
    const total = it.value || 1;
    const segs = it.segments.filter((s) => s.value > 0);
    segs.forEach((s, si) => {
      const sl = (s.value / total) * L;
      if (sl < 0.4) return;
      const gap = si < segs.length - 1 && sl > 4 ? 1.5 : 0;
      el('path', { class: `seg-path seg-${s.cat}`, d: sectorPath(r, r + sl - gap, a0, a1) }, g);
      r += sl;
    });
    barEls.set(it.id, g);
    const [ax, ay] = polar(R0 + L + 7, mid);
    anchors.push({ it, mid, ax, ay, right: Math.sin(mid) >= 0 || (n === 1) });
  });

  // Callout labels: two columns (left/right), relaxed vertically so none overlap.
  for (const right of [true, false]) {
    const side = anchors.filter((a) => a.right === right).sort((a, b) => a.ay - b.ay);
    const ys = relaxLabels(side.map((a) => a.ay));
    side.forEach((a, i) => {
      const y = ys[i];
      const ex = right ? CX + ELBOW_X : CX - ELBOW_X;
      const lx = right ? CX + LABEL_X : CX - LABEL_X;
      el('polyline', { class: 'r-leader', points: `${fx(a.ax)},${fx(a.ay)} ${fx(ex)},${fx(y)} ${fx(lx + (right ? -6 : 6))},${fx(y)}` }, labels);
      el('circle', { class: `r-dot seg-${a.it.segments.find((s) => s.value > 0)?.cat ?? 'unknown'}`, cx: fx(a.ax), cy: fx(a.ay), r: 2.6 }, labels);
      const t = el('text', { class: 'r-label', x: fx(lx), y: fx(y + 4), 'text-anchor': right ? 'start' : 'end', 'data-id': a.it.id }, labels);
      if (a.it.locked) {
        const lk = el('tspan', { class: 'l-lock' }, t);
        lk.textContent = right ? '🔒 ' : '';
      }
      const nm = el('tspan', { class: 'l-name' }, t);
      nm.textContent = truncate(a.it.name, 22);
      const sz = el('tspan', { class: 'l-size' }, t);
      sz.textContent = ` — ${format(a.it.value)}`;
      if (a.it.locked && !right) {
        const lk = el('tspan', { class: 'l-lock' }, t);
        lk.textContent = ' 🔒';
      }
      labelEls.set(a.it.id, t);
    });
  }
  // labels after bars so they're on top, but inside the animated group
  bars.appendChild(labels);

  // Central ring: breakdown of the current folder
  const centerG = el('g', { class: `r-center-hit${center.canGoUp ? ' can-up' : ''}`, tabindex: center.canGoUp ? 0 : -1, role: center.canGoUp ? 'button' : 'img', 'aria-label': center.canGoUp ? 'Go up one folder' : center.name }, svg);
  el('circle', { cx: CX, cy: CY, r: R0 - 26, class: 'r-center' }, centerG);
  const totalB = CATS.reduce((s, c) => s + (center.breakdown[c] || 0), 0) || 1;
  let a = 0;
  const ringR1 = R0 - 19;
  const ringR2 = R0 - 7;
  el('circle', { cx: CX, cy: CY, r: (ringR1 + ringR2) / 2, class: 'r-track' }, centerG);
  for (const c of CATS) {
    const v = center.breakdown[c] || 0;
    if (!v) continue;
    const span = (v / totalB) * Math.PI * 2;
    const gap = span > 0.06 ? 0.018 : 0;
    if (span >= Math.PI * 2 - 1e-6) {
      el('path', { class: `seg-${c}`, d: sectorPath(ringR1, ringR2, 0, Math.PI) }, centerG);
      el('path', { class: `seg-${c}`, d: sectorPath(ringR1, ringR2, Math.PI, Math.PI * 2 - 1e-4) }, centerG);
    } else if (span > 0.004) {
      el('path', { class: `seg-${c}`, d: sectorPath(ringR1, ringR2, a, a + span - gap) }, centerG);
    }
    a += span;
  }
  const t1 = el('text', { x: CX, y: CY - 22, 'text-anchor': 'middle', class: 'r-c-name' }, centerG);
  t1.textContent = truncate(center.name, 18);
  const t2 = el('text', { x: CX, y: CY + 10, 'text-anchor': 'middle', class: 'r-c-size' }, centerG);
  t2.textContent = format(center.size);
  const t3 = el('text', { x: CX, y: CY + 32, 'text-anchor': 'middle', class: 'r-c-sub' }, centerG);
  t3.textContent = center.subtitle;
  if (center.canGoUp) {
    const t4 = el('text', { x: CX, y: CY + 52, 'text-anchor': 'middle', class: 'r-c-up' }, centerG);
    t4.textContent = '↑ up one level';
  }

  return { bars, barEls, labelEls, centerG };
}
