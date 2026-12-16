// Single-series line chart in plain SVG, with tap/drag tooltip.
// points: [{ x: timestamp, y: number, detail: string, pr?: bool, badge?: string }], sorted by x.
// pr points are drawn as highlighted dots; badge is shown in the tooltip.

import { h, fmtW } from './util.js';

const NS = 'http://www.w3.org/2000/svg';
const W = 340, H = 210;
const M = { top: 14, right: 14, bottom: 26, left: 40 };

function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  el.append(...kids);
  return el;
}

function niceStep(range, count) {
  const raw = range / Math.max(count, 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return step * mag;
}

const fmtTick = (v) => (Math.abs(v) >= 10000 ? `${Math.round(v / 1000)}K` : String(Math.round(v * 10) / 10));
const fmtAxisDate = new Intl.DateTimeFormat('it-CH', { day: 'numeric', month: 'short' });
const fmtTipDate = new Intl.DateTimeFormat('it-CH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

// Double progression, one point per session: reps of the first working set against the rep range (shaded band).
// The line breaks whenever the weight changes and the new weight is written above, so going back to fewer
// reps with more weight does not look like a drop.
// points: [{ x: timestamp, reps, weight, pr?: bool, badge?: string }], oldest first.
export function repsChart(points, { min, max }) {
  const H2 = 220, T = 34, B = 26, L = 30, R = 12;
  const lo = Math.max(0, Math.min(min ?? Infinity, ...points.map((p) => p.reps)) - 1);
  const hi = Math.max(max ?? 0, ...points.map((p) => p.reps)) + 1;
  const pw = W - L - R, ph = H2 - T - B, slot = pw / points.length;
  const sx = (i) => L + slot * (i + 0.5), sy = (v) => T + ph - ((v - lo) / (hi - lo)) * ph;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H2}`, class: 'chart-svg', role: 'img',
    'aria-label': `Ripetizioni della prima serie, seduta per seduta: ${points.map((p) => `${p.reps} con ${fmtW(p.weight)} kg`).join(', ')}` });
  if (min != null && max != null) {
    svg.append(s('rect', { x: L, width: pw, y: sy(max + 0.5), height: sy(min - 0.5) - sy(max + 0.5), class: 'band' }));
    for (const v of new Set([min, max])) svg.append(s('text', { x: L - 6, y: sy(v) + 4, class: 'tick', 'text-anchor': 'end' }, String(v)));
  }
  // ---- one run per weight
  const runs = [];
  points.forEach((p, i) => { if (i && Math.abs(points[i - 1].weight - p.weight) < 1e-6) runs.at(-1).push(i); else runs.push([i]); });
  let labelEnd = -Infinity;
  runs.forEach((run, k) => {
    const x = L + slot * run[0];
    if (k) svg.append(s('line', { x1: x, x2: x, y1: T - 8, y2: T + ph, class: 'grid' }));
    if (run.length > 1) svg.append(s('path', { class: 'line', d: run.map((i, j) => `${j ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(points[i].reps).toFixed(1)}`).join(' ') }));
    const label = fmtW(points[run[0]].weight), y = x + 3 < labelEnd ? 11 : 24;   // second row when the labels would touch
    svg.append(s('text', { x: x + 3, y, class: 'tick weight' }, label));
    if (y === 24) labelEnd = x + 3 + label.length * 7 + 4;
  });
  points.forEach((p, i) => svg.append(s('circle', { cx: sx(i), cy: sy(p.reps), r: p.pr ? 5.5 : 4.5, class: p.pr ? 'dot pr' : 'dot' })));
  svg.append(s('text', { x: sx(0), y: H2 - 6, class: 'tick', 'text-anchor': points.length > 1 ? 'start' : 'middle' }, fmtAxisDate.format(new Date(points[0].x))));
  if (points.length > 1) svg.append(s('text', { x: W - R, y: H2 - 6, class: 'tick', 'text-anchor': 'end' }, fmtAxisDate.format(new Date(points.at(-1).x))));

  const focus = s('circle', { r: 7.5, class: 'ring' });
  const hit = s('rect', { x: 0, y: 0, width: W, height: H2, fill: 'transparent' });
  svg.append(focus, hit);
  const tip = h('div', { class: 'chart-tip' });
  const select = (i) => {
    const p = points[i];
    focus.setAttribute('cx', sx(i)); focus.setAttribute('cy', sy(p.reps));
    tip.replaceChildren(...[h('b', null, `${p.reps} × ${fmtW(p.weight)} kg`), h('span', null, ` · ${fmtTipDate.format(new Date(p.x))}`),
      p.badge ? h('div', { class: 'chart-badge' }, p.badge) : null].filter(Boolean));
  };
  const at = (e) => { const r = svg.getBoundingClientRect(); return Math.min(points.length - 1, Math.max(0, Math.floor((((e.clientX - r.left) / r.width) * W - L) / slot))); };
  hit.addEventListener('pointerdown', (e) => select(at(e)));
  hit.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') select(at(e)); });
  select(points.length - 1);
  return h('div', { class: 'chart' }, tip, svg);
}

export function lineChart(points, { unit = 'kg', decimals = 1 } = {}) {
  const wrap = h('div', { class: 'chart' });
  if (!points.length) {
    wrap.append(h('div', { class: 'chart-empty' }, 'Nessun dato nel periodo scelto.'));
    return wrap;
  }

  // ---- scales
  let x0 = points[0].x, x1 = points[points.length - 1].x;
  if (x0 === x1) { x0 -= 86400000 * 3; x1 += 86400000 * 3; }
  let yMin = Math.min(...points.map((p) => p.y)), yMax = Math.max(...points.map((p) => p.y));
  const minSpan = Math.max(Math.abs(yMax) * 0.15, 2);   // avoid exaggerating tiny changes
  if (yMax - yMin < minSpan) { const mid = (yMax + yMin) / 2; yMin = mid - minSpan / 2; yMax = mid + minSpan / 2; }
  const step = niceStep(yMax - yMin, 4);
  yMin = Math.floor(yMin / step) * step;
  yMax = Math.ceil(yMax / step) * step;
  if (yMin < 0 && points.every((p) => p.y >= 0)) yMin = 0;

  const pw = W - M.left - M.right, ph = H - M.top - M.bottom;
  const sx = (x) => M.left + ((x - x0) / (x1 - x0)) * pw;
  const sy = (y) => M.top + ph - ((y - yMin) / (yMax - yMin)) * ph;

  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg', role: 'img', 'aria-label': 'Grafico dell\'andamento' });

  // ---- grid + y ticks
  for (let v = yMin; v <= yMax + step / 2; v += step) {
    const y = sy(v);
    svg.append(s('line', { x1: M.left, x2: W - M.right, y1: y, y2: y, class: 'grid' }));
    svg.append(s('text', { x: M.left - 6, y: y + 4, class: 'tick', 'text-anchor': 'end' }, fmtTick(v)));
  }
  // ---- x ticks: first, last and up to 2 in between (by time)
  const xt = [x0, x1];
  const span = x1 - x0;
  if (span > 86400000 * 20) xt.splice(1, 0, x0 + span / 3, x0 + (2 * span) / 3);
  xt.forEach((x, i) => {
    const anchor = i === 0 ? 'start' : i === xt.length - 1 ? 'end' : 'middle';
    svg.append(s('text', { x: sx(x), y: H - 6, class: 'tick', 'text-anchor': anchor }, fmtAxisDate.format(new Date(x))));
  });

  // ---- area wash + line + dots
  const coords = points.map((p) => [sx(p.x), sy(p.y)]);
  const d = coords.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  if (coords.length > 1) {
    svg.append(s('path', { d: `${d} L${coords.at(-1)[0].toFixed(1)},${M.top + ph} L${coords[0][0].toFixed(1)},${M.top + ph} Z`, class: 'area' }));
    svg.append(s('path', { d, class: 'line' }));
  }
  const showDots = points.length <= 40;
  if (showDots) coords.forEach(([x, y], i) => svg.append(s('circle', { cx: x, cy: y, r: points[i].pr ? 5.5 : 4, class: points[i].pr ? 'dot pr' : 'dot' })));
  else coords.forEach(([x, y], i) => { if (points[i].pr) svg.append(s('circle', { cx: x, cy: y, r: 5, class: 'dot pr' })); });

  // ---- end label (latest value)
  const [lx, ly] = coords.at(-1);
  svg.append(s('circle', { cx: lx, cy: ly, r: points.at(-1).pr ? 6 : 5, class: points.at(-1).pr ? 'dot end pr' : 'dot end' }));

  // ---- hover / tap layer
  const cross = s('line', { y1: M.top, y2: M.top + ph, class: 'cross', visibility: 'hidden' });
  const focus = s('circle', { r: 6, class: 'dot focus', visibility: 'hidden' });
  svg.append(cross, focus);
  const hit = s('rect', { x: M.left - 10, y: 0, width: pw + 20, height: H, fill: 'transparent' });
  svg.append(hit);

  const tip = h('div', { class: 'chart-tip' });
  const fmtVal = (v) => `${(Math.round(v * 10 ** decimals) / 10 ** decimals).toLocaleString('it-CH')} ${unit}`;
  const select = (i) => {
    const p = points[i];
    const [x, y] = coords[i];
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
    focus.setAttribute('cx', x); focus.setAttribute('cy', y); focus.setAttribute('visibility', 'visible');
    // replaceChildren() stringifies null/false ("null" in the UI), so only pass real nodes.
    tip.replaceChildren(...[
      h('b', null, fmtVal(p.y)),
      h('span', null, ` · ${fmtTipDate.format(new Date(p.x))}`),
      p.detail ? h('div', { class: 'small muted' }, p.detail) : null,
      p.badge ? h('div', { class: 'chart-badge' }, p.badge) : null,
    ].filter(Boolean));
  };
  const nearest = (evt) => {
    const r = svg.getBoundingClientRect();
    const vx = ((evt.clientX - r.left) / r.width) * W;
    let best = 0;
    for (let i = 1; i < coords.length; i++) if (Math.abs(coords[i][0] - vx) < Math.abs(coords[best][0] - vx)) best = i;
    return best;
  };
  hit.addEventListener('pointerdown', (e) => select(nearest(e)));
  hit.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') select(nearest(e)); });
  select(points.length - 1);

  wrap.append(tip, svg);
  return wrap;
}
