// Panoramica: read-only screen for computer and iPad, fed by a backup file.
// The snapshot lives in its own database ("gymlog-view"): the training log is never read or written here.

import { h, fmtW, fmtDate, relDays } from './util.js';
import { validateBackup } from './db.js';
import { analyse, MAX_MINUTES } from './overview-data.js';

export const isWide = () => matchMedia('(min-width: 768px) and (min-height: 600px)').matches;   // not a phone, even sideways

let snap = null;
let loaded = false;
let weeks = 4;
let gym = 'all';
let sort = 'stato';

// ---------- Snapshot storage ----------

function store(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('gymlog-view', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('snapshot');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const t = db.transaction('snapshot', mode);
      const req = fn(t.objectStore('snapshot'));
      t.oncomplete = () => { db.close(); resolve(req.result); };
      t.onerror = t.onabort = () => { db.close(); reject(t.error); };
    };
  });
}

// Several files may be picked at once: the most recent export wins.
async function openFiles(files, { toast, render }) {
  let best = null, error = null;
  for (const f of files) {
    try {
      const obj = validateBackup(JSON.parse(await f.text()));
      if (!Date.parse(obj.exportedAt)) throw new Error('Backup senza data di esportazione.');
      if (!best || obj.exportedAt > best.exportedAt) best = obj;
    } catch (e) { error = e instanceof SyntaxError ? 'File non leggibile (JSON non valido).' : e.message; }
  }
  if (!best) { if (error) toast(error, null, 5000); return; }
  const older = snap && best.exportedAt < snap.exportedAt;
  snap = best;
  let saved = true;
  try { await store('readwrite', (s) => s.put(best, 'current')); } catch { saved = false; }
  toast(older ? 'Attenzione: backup più vecchio di quello di prima' : saved ? 'Backup aperto' : 'Backup aperto, ma non resterà salvato qui', null, 4000);
  render();
}

function pick(ui) {
  const input = h('input', { type: 'file', accept: '.json,application/json', multiple: true, style: 'display:none' });
  input.addEventListener('change', () => { const files = [...input.files]; input.remove(); openFiles(files, ui); });
  document.body.append(input);
  input.click();
}

export function initOverview(ui) {
  const active = () => location.hash.startsWith('#/panoramica');
  window.addEventListener('dragover', (e) => { if (active()) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (active()) { e.preventDefault(); openFiles([...e.dataTransfer.files], ui); } });
}

// ---------- Screen ----------

const num = (v) => (Math.round(v * 10) / 10).toLocaleString('it-CH');
const dm = (t) => new Date(t).toLocaleDateString('it-CH', { day: 'numeric', month: 'short' });
const wd = (t) => new Date(t).toLocaleDateString('it-CH', { weekday: 'short' });
const setText = (s) => `${s.weight == null ? 'corpo libero' : fmtW(s.weight)} × ${s.reps}`;

const STATUS = {   // label, tone, order in the table
  calo: ['In calo', 'bad', 0], fermo: ['Fermo', 'warn', 1], aumenta: ['Aumenta', 'good', 2], sale: ['Sale', 'good', 3],
  stabile: ['Stabile', '', 4], pochi: ['Pochi dati', '', 5], pausa: ['In pausa', '', 6],
};

function choice(label, options, value, onChange) {
  return h('div', { class: 'seg mini', role: 'group', 'aria-label': label }, options.map(([v, l]) =>
    h('button', { class: v === value ? 'on' : '', 'aria-pressed': String(v === value), onclick: () => onChange(v) }, l)));
}

export function spark(points) {
  if (points.length < 2) return null;
  const W = 96, H = 26, lo = Math.min(...points), hi = Math.max(...points), r = hi - lo || 1;
  const xy = points.map((p, i) => [3 + (i / (points.length - 1)) * (W - 6), hi === lo ? H / 2 : H - 3 - ((p - lo) / r) * (H - 6)]);
  const t = document.createElement('template');
  t.innerHTML = `<svg class="ov-spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><polyline points="${xy.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')}"/><circle cx="${xy.at(-1)[0].toFixed(1)}" cy="${xy.at(-1)[1].toFixed(1)}" r="3"/></svg>`;
  return t.content.firstChild;
}

function musclesCard(a) {
  const scale = Math.max(10, ...a.muscles.map((m) => m.direct + m.indirect));
  return h('section', { class: 'card' }, h('h2', null, 'Serie per muscolo a settimana'),
    h('p', { class: 'small muted' }, 'Pieno: serie dirette. Chiaro: serie indirette, contate a metà.'),
    h('table', { class: 'ov-mus' },
      h('thead', null, h('tr', null, h('th', null, 'Muscolo'), h('th', null, h('span', { class: 'ov-sr' }, 'Grafico')), h('th', null, 'Dirette'), h('th', null, 'Indirette'), h('th', null, 'Sedute'))),
      h('tbody', null, a.muscles.map((m) => h('tr', null, h('th', { scope: 'row' }, m.label),
        h('td', { class: 'ov-barcell' }, h('div', { class: 'ov-bar', 'aria-hidden': 'true' },
          h('i', { style: `width:${(m.direct / scale) * 100}%` }), h('i', { class: 'ind', style: `width:${(m.indirect / scale) * 100}%` }))),
        h('td', null, h('b', null, num(m.direct))), h('td', { class: 'muted' }, m.indirect ? num(m.indirect) : '–'), h('td', { class: 'muted' }, num(m.perWeek)))))),
    a.unknown.length ? h('p', { class: 'small muted' }, `Da classificare: ${a.unknown.join(', ')}.`) : null);
}

function calendarCard(a) {
  const grid = `grid-template-columns:64px repeat(${a.cols.length}, minmax(0, 1fr))`;
  return h('section', { class: 'card' }, h('h2', null, 'Costanza'),
    h('p', { class: 'small muted' }, `${num(a.perWeek)} sedute a settimana nel periodo scelto. Le colonne iniziano di lunedì.`),
    h('div', { class: 'ov-cal', style: grid }, h('span'), a.cols.map((c) => h('span', { class: 'ov-wk' }, dm(c.start)))),
    a.calendar.map((r) => h('div', { class: 'ov-cal', style: grid }, h('b', null, r.kind), r.cells.map((days, i) => h('span', {
      class: `ov-cell ${days.length ? 'on' : a.cols[i].open ? 'open' : ''}`, role: 'img',
      'aria-label': `${r.kind}, settimana del ${dm(a.cols[i].start)}: ${days.length ? days.map(fmtDate).join(', ') : a.cols[i].open ? 'in corso' : 'saltata'}`,
      title: days.length ? days.map(fmtDate).join(', ') : null,
    }, days.length > 1 ? `${days.length}×` : days.length ? wd(days[0]) : a.cols[i].open ? '…' : '–')))),
    h('p', { class: 'small muted' }, '– saltata · … settimana in corso · 2× due sedute'));
}

function durationCard(a) {
  return h('section', { class: 'card' }, h('h2', null, 'Durata'),
    h('p', { class: 'small muted' }, 'Dall\'inizio all\'ultima serie registrata.'),
    a.duration.length ? h('table', { class: 'ov-table' },
      h('thead', null, h('tr', null, h('th', null, 'Seduta'), h('th', null, 'Tipica'), h('th', null, 'Min–max'), h('th', null, `Limite ${MAX_MINUTES} min`))),
      h('tbody', null, a.duration.map((d) => h('tr', null, h('th', { scope: 'row' }, d.kind), h('td', null, h('b', null, `${Math.round(d.median)} min`)),
        h('td', { class: 'muted' }, `${Math.round(d.min)}–${Math.round(d.max)}`),
        h('td', null, h('span', { class: `ov-tag ${Math.round(d.median) > MAX_MINUTES ? 'warn' : 'good'}` }, Math.round(d.median) > MAX_MINUTES ? 'Oltre' : 'Ok')))))) : h('p', { class: 'muted' }, 'Nessuna durata nel periodo.'),
    a.broken.length ? h('p', { class: 'small muted' }, `Esclusa perché senza una durata affidabile: ${a.broken.map(dm).join(', ')}.`) : null);
}

function exercisesCard(a, redraw) {
  const rows = a.rows.filter((r) => gym === 'all' || r.ex.gymId === gym).sort((x, y) => (sort === 'nome' ? 0
    : sort === 'data' ? y.lastAt - x.lastAt : STATUS[x.status][2] - STATUS[y.status][2] || y.lastAt - x.lastAt) || x.ex.name.localeCompare(y.ex.name, 'it'));
  return h('section', { class: 'card' },
    h('div', { class: 'ov-head' }, h('h2', null, 'Esercizi'),
      choice('Palestra', [['all', 'Tutte'], ...a.gyms.map((g) => [g.id, g.name])], gym, (v) => { gym = v; redraw(); }),
      choice('Ordina per', [['stato', 'Stato'], ['data', 'Più recenti'], ['nome', 'Nome']], sort, (v) => { sort = v; redraw(); })),
    h('div', { class: 'ov-scroll' }, h('table', { class: 'ov-table ov-ex' },
      h('thead', null, h('tr', null, ['Esercizio', 'Stato', 'Ultima serie migliore', 'Record', 'Andamento', 'Sotto il range', 'Ultima volta'].map((t) => h('th', null, t)))),
      h('tbody', null, rows.map((r) => h('tr', null,
        h('th', { scope: 'row' }, r.ex.name, h('div', { class: 'small muted' }, `${r.gymName} · ${r.ex.repMin ?? '?'}–${r.ex.repMax ?? '?'} rip`),
          r.ex.nextNote ? h('div', { class: 'ov-note' }, `→ ${r.ex.nextNote}`) : null),
        h('td', null, h('span', { class: `ov-tag ${STATUS[r.status][1]}` }, STATUS[r.status][0])),
        h('td', null, h('b', null, setText(r.last))), h('td', { class: 'muted' }, setText(r.bestSet)),
        h('td', null, spark(r.points)),
        h('td', { class: r.belowShare >= 0.5 ? 'ov-warn' : 'muted' }, r.counted ? `${r.below} su ${r.counted}` : '–'),
        h('td', { class: 'muted' }, dm(r.lastAt))))))),
    h('details', { class: 'small muted' }, h('summary', null, 'Come leggere la tabella'),
      h('p', null, 'Ogni esercizio è confrontato solo con sé stesso, nella stessa palestra, in base all\'1RM stimato (Epley). Con più di 10 ripetizioni la stima è poco precisa: conta la direzione, non il numero.'),
      h('p', null, 'Sale: record nelle ultime due sedute, o più peso × ripetizioni totali di sempre nell\'ultima (non per top set + back-off). Fermo: nessun record da almeno 3 sedute. In calo: ultime due in media almeno il 7% sotto il migliore delle 4 precedenti. Aumenta: la prima serie ha raggiunto il massimo del range. Pochi dati: meno di 3 sedute. In pausa: non eseguito da oltre 5 settimane.'),
      h('p', null, 'Sotto il range: serie delle ultime 4 sedute con meno ripetizioni del minimo. Per gli esercizi top set + back-off conta solo la top set.')));
}

export function viewOverview(ui) {
  if (!loaded) {
    store('readonly', (s) => s.get('current')).then((v) => { snap ??= v ?? null; }).catch(() => {}).finally(() => { loaded = true; ui.render(); });
    return h('div', { class: 'empty-state' }, 'Carico…');
  }
  if (!snap) {
    return h('div', { class: 'ov-empty' }, h('h1', null, 'Panoramica'),
      h('p', null, 'Qui vedi come stanno andando gli allenamenti. I dati sono sul telefono: apri un backup per leggerli.'),
      h('ol', null, h('li', null, 'Sul telefono: Impostazioni › Backup ora, salvato in iCloud Drive.'), h('li', null, 'Qui: apri quel file, oppure trascinalo nella pagina.')),
      h('button', { class: 'btn primary', onclick: () => pick(ui) }, 'Apri backup'),
      h('p', { class: 'small muted' }, 'Sola lettura: il file resta su questo dispositivo e il diario non cambia.'));
  }
  const a = analyse(snap, weeks);
  const at = Date.parse(snap.exportedAt);
  const head = h('header', { class: 'ov-head' }, h('h1', null, 'Panoramica'),
    h('span', { class: 'small muted grow' }, `Sola lettura · dati al ${dm(at)} ${new Date(at).getFullYear()} (${relDays(at)})`),
    choice('Periodo', [[4, '4 sett.'], [8, '8 sett.'], [12, '12 sett.']], weeks, (v) => { weeks = v; ui.render(); }),
    h('button', { class: 'btn small', onclick: () => pick(ui) }, 'Apri backup'));
  if (!a) return [head, h('div', { class: 'empty-state' }, 'Nel backup non ci sono ancora serie di lavoro.')];
  return [head,
    h('p', { class: 'small muted ov-period' }, `Medie su ${a.weeks} settimane complete: ${dm(a.from)} – ${dm(a.to)}, ${a.sessions} sedute.${a.weeks < weeks ? ' Lo storico non è più lungo.' : ''}`),
    a.priorities.length ? h('section', { class: 'card' }, h('h2', null, 'Da decidere'),
      h('ul', { class: 'ov-prio' }, a.priorities.map((p) => h('li', null, h('span', { class: `ov-tag ${p.tone}` }, p.tag),
        h('div', { class: 'grow' }, h('b', null, p.title), h('div', { class: 'small muted' }, p.text)))))) : null,
    h('div', { class: 'ov-grid' }, musclesCard(a), h('div', { class: 'ov-col' }, calendarCard(a), durationCard(a))),
    exercisesCard(a, () => ui.render())];
}
