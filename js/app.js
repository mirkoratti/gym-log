import { h, uid, parseNum, fmtW, fmtSet, fmtDate, fmtDateLong, relDays, daysSince, byName, downloadBlob, stamp } from './util.js';
import * as D from './db.js';
import { icon } from './icons.js';
import { lineChart, repsChart } from './chart.js';
import { viewOverview, initOverview, isWide, spark } from './overview.js';
import { analyse, kindOf } from './overview-data.js';
import { indexSets, sessionRows, byWeek } from './history-data.js';

const { S } = D;
export const APP_VERSION = '1.8.1';
const app = document.getElementById('app');
const BACKUP_WARN_DAYS = 7;
const DEFAULT_EX = { repMin: 6, repMax: 8, increment: 2.5 };

let persisted = null;      // result of navigator.storage.persist()
let draft = null;          // values in the set editor of the session screen
// State of the Storico and Impostazioni screens: kept while the app is open, so going back finds them as they were.
let historyTab = 'andamento';
let sessKind = 'all', weeksShown = 8;
let exGym = 'all', exFilter = 'all', exQuery = '';
let muscleWeeks = 4;
let chartMetric = 'e1rm';   // every exercise opens on the 1RM: reset by navigate()
let chartRange = 'all';
let showAllHist = null;    // exercise whose whole history is open
const openFolds = new Set();   // blocks of sets left open
let setGym = null, setQuery = '';
let progOpen = false;      // progression hint expanded in the session screen
try { progOpen = localStorage.getItem('gymlog.progOpen') === '1'; } catch { /* storage unavailable */ }

// ============================================================ UI helpers

let toastTimer;
function toast(msg, action, ms = 2600) {
  const el = document.getElementById('toast');
  el.replaceChildren(msg);
  if (action) {
    el.append(h('button', { onclick: () => { el.hidden = true; action.fn(); } }, action.label));
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

function sheet(build) {
  const backdrop = h('div', { class: 'backdrop' });
  const box = h('div', { class: 'sheet', role: 'dialog' });
  const close = () => backdrop.remove();
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  box.append(...[build(close)].flat(Infinity).filter((x) => x != null && x !== false));
  backdrop.append(box);
  document.body.append(backdrop);
  return close;
}

function seg(options, value, onChange, cls = '') {
  return h('div', { class: `seg ${cls}` }, options.map((o) =>
    h('button', { class: `${o.value === value ? 'on' : ''} ${o.cls || ''}`, onclick: () => onChange(o.value) }, o.label)));
}

function currentGymId() {
  const id = S.meta.currentGymId;
  if (id && S.gyms.has(id)) return id;
  return D.gyms()[0]?.id ?? null;
}

function gymSeg() {
  const list = D.gyms();
  if (list.length < 2) return null;
  return h('div', { style: 'margin-bottom:14px' }, seg(
    list.map((g) => ({ value: g.id, label: g.name })), currentGymId(),
    async (id) => { await D.setMeta('currentGymId', id); render(); },
  ));
}

const activeSession = () => S.sessions.get(S.meta.activeSessionId) || null;
const exName = (id) => S.exercises.get(id)?.name ?? 'Esercizio eliminato';
const workSets = (sets) => sets.filter((s) => s.kind !== 'warmup');
const volume = (sets) => workSets(sets).reduce((acc, s) => acc + (s.weight || 0) * s.reps, 0);

// s may be null for a planned set that has no counterpart last time ("nuova").
function setRow(s, i, { target = false, onTap = null, sugg = null, role = null, extra = false } = {}) {
  const kind = s?.kind ?? sugg?.kind;
  const showSugg = sugg && sugg.kind === 'work' && sugg.action !== 'same';
  const pill = kind === 'warmup' ? h('span', { class: 'pill warm' }, 'Avv')
    : role === 'top' ? h('span', { class: 'pill role-top' }, 'Top')
    : role === 'backoff' ? h('span', { class: 'pill role-bo' }, 'B-off') : null;
  return h('li', { class: `${kind === 'warmup' ? 'warm' : ''} ${target ? 'target' : ''} ${onTap ? 'tap' : ''} ${extra ? 'extra' : ''}`, onclick: onTap },
    h('span', { class: 'n' }, i + 1),
    pill,
    s ? h('span', { class: 'v' }, fmtSet(s)) : h('span', { class: 'v new' }, 'nuova'),
    s?.note || showSugg || extra ? h('span', { class: 'right' },
      showSugg ? h('span', { class: `sugg ${sugg.action}` }, `→ ${fmtSet(sugg)}`) : null,
      extra ? h('span', { class: 'note muted' }, 'extra') : null,
      s?.note ? h('span', { class: 'note' }, s.note) : null) : null);
}

// Role of each set: null (warm-up or straight sets), 'top' or 'backoff'.
// Derived from position: the first working set is the top set, the following ones are back-offs.
function rolesOf(ex, sets) {
  if (!isTB(ex)) return sets.map(() => null);
  let seenTop = false;
  return sets.map((s) => {
    if (s.kind === 'warmup') return null;
    if (!seenTop) { seenTop = true; return 'top'; }
    return 'backoff';
  });
}

// Rows of the "last time" list, laid out along the plan for today.
function planRows(ex, sugg, lastSets, target = -1) {
  if (!sugg) {
    const roles = rolesOf(ex, lastSets);
    return lastSets.map((s, i) => setRow(s, i, { target: i === target, role: roles[i] }));
  }
  const rows = sugg.map((p, i) => setRow(p.from, i, { target: i === target, sugg: p, role: p.role }));
  const used = new Set(sugg.map((p) => p.from).filter(Boolean));
  const roles = rolesOf(ex, lastSets);
  lastSets.forEach((s, k) => {
    if (!used.has(s)) rows.push(setRow(s, rows.length, { role: roles[k], extra: true }));
  });
  return rows;
}

// ============================================================ Muscle groups

const MUSCLES = [
  ['petto', 'Petto'], ['schiena', 'Schiena'], ['spalle', 'Spalle'], ['bicipiti', 'Bicipiti'], ['tricipiti', 'Tricipiti'],
  ['gambe', 'Gambe'], ['glutei', 'Glutei'], ['addome', 'Addome'], ['altro', 'Altro'],
];
const MUSCLE_LABEL = Object.fromEntries(MUSCLES);
// First match wins: specific groups before generic ones ("leg curl" is legs, not biceps).
const MUSCLE_GUESS = [
  ['addome', /addom|\babs?\b|crunch|plank|obliqu|leg raise|sit.?up|core/],
  ['glutei', /glute|hip thrust|abduct|abdutt/],
  ['gambe', /\bleg\b|squat|pressa|affond|lunge|calf|polpacc|femor|quadric|hack|adduct|addutt|rumen|\brdl\b|gamb|step.?up/],
  ['tricipiti', /tricip|push.?down|french|skull|\bdips?\b/],
  ['bicipiti', /bicip|curl|hammer|martello/],
  ['spalle', /spall|shoulder|lateral|alzat|military|overhead|arnold|face.?pull|deltoid|reverse|rear|posterior|\bshrug/],
  ['schiena', /\blat\b/],   // "Lat singolo con panca" is back, not chest
  ['petto', /pett|pector|chest|panca|bench|croci|\bfly|pec.?dec|butterfly|push.?up|flession/],
  ['schiena', /schien|\blat\b|pull.?down|pulley|\brow|remator|trazion|pull.?up|chin|stacc|deadlift|dorsal|lombar|hyperext|iperest|t.?bar/],
];
const guessMuscle = (name = '') => MUSCLE_GUESS.find(([, re]) => re.test(name.toLowerCase()))?.[0] ?? 'altro';
const muscleOf = (ex) => (MUSCLE_LABEL[ex?.muscle] ? ex.muscle : guessMuscle(ex?.name));

// [[muscleKey, exercises]] in the fixed order of MUSCLES, empty groups left out.
function byMuscle(exs) {
  const groups = new Map(MUSCLES.map(([k]) => [k, []]));
  for (const e of exs) groups.get(muscleOf(e)).push(e);
  return [...groups].filter(([, list]) => list.length);
}

// ============================================================ Progression (double progression)
// For each working set, compared with the set in the same position last time:
//   reps >= max of range  -> +increment kg, back to min reps
//   reps <  min of range  -> same weight, aim for min reps
//   otherwise             -> same weight, +1 rep
// Warm-up sets are repeated as they were.

// Top set + back-off ("topBackoff"): the first working set follows the rule above on the
// exercise range; back-offs take the weight of TODAY's top set (or the suggested one) minus
// backoff.pct %, rounded to the increment, with their own rep range.

const BACKOFF_DEFAULT = { pct: 10, sets: 2, repMin: 8, repMax: 10 };
const isTB = (ex) => ex?.scheme === 'topBackoff';
const backoffOf = (ex) => ({ ...BACKOFF_DEFAULT, ...(ex.backoff || {}) });
const r2 = (w) => Math.round(w * 100) / 100;
// Nearest multiple of step, halves rounded up.
const roundTo = (w, step) => (step > 0 ? r2(Math.floor(w / step + 0.5 + 1e-9) * step) : r2(w));
const sameW = (a, b) => Math.abs(a - b) < 1e-6;

function straightStep(s, min, max, inc) {
  if (s.reps >= max) return { kind: 'work', weight: r2(s.weight + inc), reps: min, action: 'up' };
  if (s.reps < min) return { kind: 'work', weight: s.weight, reps: min, action: 'hold' };
  return { kind: 'work', weight: s.weight, reps: s.reps + 1, action: 'rep' };
}

// New first-set weight when that set stayed below the range in the last two sessions, the second time
// with no less weight: about -10%, in whole increments so it stays on weights that exist.
// Null when no change is due, or when one increment would already be too big a cut.
function lowerTo(last, prev, min, inc) {
  if (!last || !prev || !(last.weight > 0) || last.reps >= min || prev.reps >= min) return null;
  if (last.weight < prev.weight && !sameW(last.weight, prev.weight)) return null;   // already lowered: give it a second try
  const w = r2(last.weight - Math.max(1, Math.round((last.weight * 0.1) / inc)) * inc);
  return w >= last.weight * 0.75 ? w : null;
}

// Returns the plan for today: [{ kind, weight, reps, action, role, from }] where `from` is the
// set of last time it derives from (null for a new back-off). todaySets only matter for topBackoff;
// prevSets are the sets of the session before the last one.
function suggestFor(ex, lastSets, todaySets = [], prevSets = []) {
  if (!lastSets?.length || ex.repMax == null) return null;
  const max = ex.repMax;
  const min = ex.repMin ?? max;
  const inc = ex.increment || DEFAULT_EX.increment;
  const warm = (s) => ({ kind: 'warmup', weight: s.weight, reps: s.reps, action: 'same', role: null, from: s });

  const firstWork = (sets) => (sets || []).find((s) => s.kind !== 'warmup');
  const low = lowerTo(firstWork(lastSets), firstWork(prevSets), min, inc);
  const step = (s) => (low != null && s.weight > low && !sameW(s.weight, low)   // no later set heavier than the new first one
    ? { kind: 'work', weight: low, reps: Math.min(max, Math.max(min, s.reps)), action: 'down' } : straightStep(s, min, max, inc));

  if (!isTB(ex)) {
    const plan = lastSets.map((s) => (s.kind === 'warmup' ? warm(s) : { ...step(s), role: null, from: s }));
    return easeToday(plan, todaySets.filter((s) => s.kind !== 'warmup'), min, max, inc);
  }

  const lastWork = lastSets.filter((s) => s.kind !== 'warmup');
  if (!lastWork.length) return null;
  const bo = backoffOf(ex);
  const plan = lastSets.filter((s) => s.kind === 'warmup').map(warm);
  const top = { ...step(lastWork[0]), role: 'top', from: lastWork[0] };
  plan.push(top);

  const todayTop = todaySets.find((s) => s.kind !== 'warmup');
  const topW = todayTop ? todayTop.weight : top.weight;
  const boW = roundTo(topW * (1 - bo.pct / 100), inc);
  const lastBo = lastWork.slice(1);
  for (let k = 0; k < bo.sets; k++) {
    const prev = lastBo[k] || null;
    let reps, action;
    if (prev && sameW(prev.weight, boW)) {
      reps = Math.min(prev.reps + 1, bo.repMax);
      action = reps > prev.reps ? 'rep' : 'hold';
    } else {
      reps = bo.repMin;
      action = !prev ? 'new' : boW > prev.weight ? 'up' : 'hold';
    }
    plan.push({ kind: 'work', weight: boW, reps, action, role: 'backoff', from: prev, base: topW, fromToday: !!todayTop });
  }
  return plan;
}

// Straight sets: once a set of today stops at the minimum of the range or below, the sets still to do are
// not heavier than about 10% less, in whole increments. When one increment would already cut more than 25%
// the plan stays as it is. After that a set well inside the range at a higher weight lifts the limit again.
function easeToday(plan, todayWork, min, max, inc) {
  let cap = Infinity, after = null;
  for (const s of todayWork) {
    if (!(s.weight > 0)) continue;
    if (s.reps <= min) {
      const w = r2(s.weight - Math.max(1, Math.round((s.weight * 0.1) / inc)) * inc);
      if (w >= s.weight * 0.75 && w < cap) { cap = w; after = s; }
    } else if (cap < Infinity && (s.weight > cap || s.reps < max)) cap = s.weight;
  }
  if (cap === Infinity) return plan;
  let k = -1;
  return plan.map((p) => (p.kind === 'warmup' || ++k < todayWork.length || p.weight <= cap || sameW(p.weight, cap)
    ? p : { ...p, weight: cap, reps: min, action: 'down', after }));
}

// Index in the plan of the set to do next. Warm-up and working sets are counted separately, so a warm-up
// added or skipped today does not shift the rest. plan: the suggestions, or the sets of last time.
// kind: 'work' when the warm-ups still planned are being skipped.
function nextIndex(plan, today, kind = null) {
  const work = today.filter((s) => s.kind !== 'warmup').length;
  const at = (want) => plan.map((p, i) => ((p.kind === 'warmup') === want ? i : -1)).filter((i) => i >= 0);
  const workAt = at(false);
  if (!work && kind !== 'work') {
    const warmAt = at(true).filter((i) => !workAt.length || i < workAt[0]);
    if (today.length < warmAt.length) return warmAt[today.length];
  }
  return workAt[work] ?? plan.length;
}

// Done when the planned working sets are done: warm-ups never count.
function isDone(ex, sugg, today, lastSets) {
  const work = (sets) => sets.filter((s) => s.kind !== 'warmup').length;
  if (sugg && isTB(ex)) return work(today) >= 1 + backoffOf(ex).sets;
  const plan = sugg ?? lastSets;
  return work(plan) ? work(today) >= work(plan) : plan.length > 0 && today.length >= plan.length;
}

function suggestionSummaryTB(ex, sugg) {
  const top = sugg.find((p) => p.role === 'top');
  const bos = sugg.filter((p) => p.role === 'backoff');
  if (!top) return null;
  const bo = backoffOf(ex);
  const max = ex.repMax, min = ex.repMin ?? ex.repMax, inc = fmtW(ex.increment || DEFAULT_EX.increment);
  const ic = { up: '↑', rep: '+1', hold: '=', down: '↓' }[top.action];
  const topTitle = top.action === 'up' ? `Top +${inc} kg → ${fmtW(top.weight)} × ${top.reps}` : `Top ${fmtW(top.weight)} × ${top.reps}`;
  const boTitle = bos.length ? ` · B-off ${fmtW(bos[0].weight)} × ${bos.map((b) => b.reps).join('/')}` : '';
  const topText = top.action === 'up'
    ? `Top: arrivata a ${max} ripetizioni (range ${min}–${max}), +${inc} kg e riparti da ${min}.`
    : top.action === 'rep'
      ? `Top: stesso peso, +1 ripetizione. A ${max} ripetizioni sali di ${inc} kg.`
      : top.action === 'down'
        ? `Top: sotto le ${min} ripetizioni per due sedute di fila, scala a ${fmtW(top.weight)} kg e riparti da ${min}.`
        : `Top: sotto le ${min} ripetizioni, stesso peso con obiettivo ${min}.`;
  let boText = '';
  if (bos.length) {
    const b = bos[0];
    const changed = bos.some((x) => x.action === 'up' || x.action === 'new' || (x.from && !sameW(x.from.weight, x.weight)));
    boText = ` Back-off: −${fmtW(bo.pct)}% della top ${b.fromToday ? 'di oggi' : 'suggerita'} (${fmtW(b.base)} kg → ${fmtW(b.weight)} kg, arrotondato a ${inc} kg)`
      + (changed ? `, peso cambiato: riparti da ${bo.repMin} ripetizioni.` : `, stesso peso dell'ultima volta: +1 ripetizione (max ${bo.repMax}).`);
  }
  return { icon: ic, title: topTitle + boTitle, text: topText + boText };
}

function suggestionSummary(ex, sugg) {
  if (sugg && isTB(ex)) return suggestionSummaryTB(ex, sugg);
  const work = (sugg || []).filter((x) => x.kind === 'work');
  if (!work.length) return null;
  const n = (a) => work.filter((x) => x.action === a).length;
  const max = ex.repMax, min = ex.repMin ?? ex.repMax, inc = fmtW(ex.increment || DEFAULT_EX.increment);
  const range = `range ${min}–${max} rip`;
  const eased = work.find((x) => x.after);
  if (eased) {
    const s = eased.after;
    return { icon: '↓', title: `Scala il peso: ${fmtW(eased.weight)} kg`, text: `Hai appena fatto ${s.reps} × ${fmtW(s.weight)} kg, ${s.reps < min ? 'sotto il' : 'al'} minimo di ${min} (${range}): per le prossime serie prova ${fmtW(eased.weight)} kg.` };
  }
  if (n('down')) {
    const w = fmtW(work.find((x) => x.action === 'down').weight);
    return { icon: '↓', title: `Scala il peso: ${w} kg`, text: `La prima serie è rimasta sotto le ${min} ripetizioni per due sedute di fila (${range}): scendi a ${w} kg e riparti da ${min}.` };
  }
  if (n('up')) {
    const rest = n('rep') ? ' Nelle altre serie: stesso peso, +1 ripetizione.' : '';
    return { icon: '↑', title: `Aumenta il peso: +${inc} kg`, text: `${n('up')} ${n('up') === 1 ? 'serie è arrivata' : 'serie sono arrivate'} a ${max} ripetizioni (${range}): sali di ${inc} kg e riparti da ${min}.${rest}` };
  }
  if (n('rep')) {
    return { icon: '+1', title: 'Una ripetizione in più', text: `Nessuna serie ha raggiunto ${max} ripetizioni (${range}): stesso peso, +1 ripetizione per serie. Quando arrivi a ${max} sali di ${inc} kg.` };
  }
  return { icon: '=', title: 'Mantieni il peso', text: `Le serie erano sotto le ${min} ripetizioni (${range}): stesso peso, obiettivo ${min} ripetizioni.` };
}

function progressCard(ex, sugg, { collapsible = false } = {}) {
  const sum = suggestionSummary(ex, sugg);
  if (!sum) return null;
  if (!collapsible) {
    return h('div', { class: 'prog-card' },
      h('span', { class: 'prog-icon' }, sum.icon),
      h('div', { class: 'grow' }, h('b', null, sum.title), h('div', { class: 'small muted' }, sum.text)));
  }
  const card = h('button', {
    class: `prog-card collapsible ${progOpen ? 'open' : ''}`, 'aria-expanded': progOpen ? 'true' : 'false',
    onclick: () => {
      progOpen = !progOpen;
      try { localStorage.setItem('gymlog.progOpen', progOpen ? '1' : '0'); } catch { /* ignore */ }
      card.classList.toggle('open', progOpen);
      card.setAttribute('aria-expanded', progOpen ? 'true' : 'false');
      fitPanelPadding();
    },
  },
  h('span', { class: 'prog-icon' }, sum.icon),
  h('div', { class: 'grow' }, h('b', null, sum.title), h('div', { class: 'small muted prog-text' }, sum.text)),
  h('span', { class: 'prog-chev' }, icon('chevron', 20)));
  return card;
}

// ============================================================ Rest timer
// Counts up from the last set logged in the active session: logging a set resets it,
// undoing a set brings back the previous time. Derived from timestamps, so it survives
// app restarts and the phone being locked.

const REST_HIDE_AFTER = 30 * 60 * 1000;

function restStart(sess) {
  let last = 0;
  for (const s of S.sets.values()) if (s.sessionId === sess.id && s.ts > last) last = s.ts;
  return last;
}

function fmtClock(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

// Rest target in seconds. Set per exercise (restMin/restMax), otherwise guessed: long for compound lifts,
// short for isolation. Lateral raise is isolation but keeps the long rest on purpose.
const REST_LONG = [120, 180], REST_SHORT = [60, 90];
const ISOLATION = /curl|extension|tricip|hyperext|iperest|\bfly\b|pector|croci/;
const COMPOUND = /press|bench|panca|manubri 30|squat|stacc|rumen|hip thrust|\brow\b|remator|pulley|\blat\b|pull.?down|pull.?up|trazion|\bchin|\bdips?\b|affond|lunge|lateral raise/;
function restDefault(ex) {
  const n = (ex?.name ?? '').toLowerCase();
  return isTB(ex) || (COMPOUND.test(n) && !ISOLATION.test(n)) ? REST_LONG : REST_SHORT;
}
const restTarget = (ex) => (ex?.restMin > 0 && ex?.restMax >= ex.restMin ? [ex.restMin, ex.restMax] : restDefault(ex));

// Target after the last logged set; none after a warm-up.
function restGoal(sess) {
  const last = D.setsOf(sess.id).at(-1);
  return last && last.kind !== 'warmup' ? restTarget(S.exercises.get(last.exerciseId)) : null;
}

// Tap toggles between rest time and total workout time; logging a set switches back to rest.
let timerMode = 'rest';

function fmtLong(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(t / 3600);
  return hrs ? `${hrs}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}` : fmtClock(ms);
}

function restTimer(sess) {
  const goal = restGoal(sess);
  const el = h('button', {
    class: 'rest-timer', id: 'rest-timer', type: 'button',
    'data-rest': restStart(sess) || '', 'data-total': sess.startedAt,
    'data-lo': goal?.[0], 'data-hi': goal?.[1],
    onclick: () => { timerMode = timerMode === 'rest' ? 'total' : 'rest'; updateRestTimer(el); },
  },
  h('span', { class: 'ico ico-rest' }, icon('timer', 18)),
  h('span', { class: 'ico ico-total' }, icon('total', 18)),
  h('span', { class: 'rest-lbl' }, ''),
  h('span', { class: 'rest-val' }, ''));
  updateRestTimer(el);
  return el;
}

function updateRestTimer(el = document.getElementById('rest-timer')) {
  if (!el) return;
  const now = Date.now();
  const rest = Number(el.dataset.rest);
  const restOk = rest > 0 && now - rest < REST_HIDE_AFTER;
  const mode = timerMode === 'total' || !restOk ? 'total' : 'rest';
  el.dataset.mode = mode;
  const sec = (now - rest) / 1000, lo = Number(el.dataset.lo), hi = Number(el.dataset.hi);
  const phase = mode !== 'rest' || !hi || sec < lo ? '' : sec <= hi ? 'ready' : 'over';
  el.dataset.phase = phase;
  el.querySelector('.rest-lbl').textContent = mode === 'rest' ? 'rec' : 'tot';
  el.querySelector('.rest-val').textContent = mode === 'rest' ? fmtClock(now - rest) : fmtLong(now - Number(el.dataset.total));
  el.setAttribute('aria-label', mode === 'rest'
    ? `Recupero dall'ultima serie${hi ? `, obiettivo ${fmtClock(lo * 1000)}–${fmtClock(hi * 1000)}` : ''}. Tocca per il tempo totale`
    : 'Tempo totale dell\'allenamento. Tocca per il recupero');
}

setInterval(() => updateRestTimer(), 500);
document.addEventListener('visibilitychange', () => { if (!document.hidden) updateRestTimer(); });

// ============================================================ Screen wake lock
// Keeps the screen on while a workout is open (Safari 16.4+, Home Screen apps from iOS 18.4).
// The browser drops the lock when the app is hidden, so it is re-requested on return
// and on the next tap if a request was refused.

let wakeLock = null;
let wantWake = false;

async function requestWake() {
  if (!wantWake || wakeLock || document.hidden || !('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
    if (!wantWake) { wakeLock.release().catch(() => {}); }
  } catch { wakeLock = null; }
}

function syncWakeLock(on) {
  wantWake = on;
  if (on) requestWake();
  else if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) requestWake(); });
// iOS «shake to undo»: re-assigning the value clears the field's undo stack, so shaking the phone shows nothing.
const clearUndo = (e) => { const el = e.target; if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.value = el.value; };
document.addEventListener('focusout', clearUndo);
// iOS: opening the keyboard scrolls the page to reveal the field and, once it closes, can leave the
// (fixed) layout shifted so taps land on the wrong buttons. Put the page back at 0 when the keyboard goes away.
const isField = (el) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
// Not on the overview: it is long, has no fields, and would jump to the top at every click, zoom or rotation.
const resetViewport = () => { if (!isField(document.activeElement) && !document.body.classList.contains('in-overview')) window.scrollTo(0, 0); };
document.addEventListener('focusout', () => { [0, 100, 300, 600].forEach((ms) => setTimeout(resetViewport, ms)); });
window.visualViewport?.addEventListener('resize', resetViewport);
window.visualViewport?.addEventListener('scroll', () => { if (!isField(document.activeElement) && window.visualViewport.offsetTop) resetViewport(); });
document.addEventListener('change', clearUndo);
document.addEventListener('pointerdown', () => { if (wantWake && !wakeLock) requestWake(); }, { passive: true });

function fitPanelPadding() {
  // Kept for callers; the session layout no longer needs extra padding under a fixed panel.
  app.style.paddingBottom = '';
}

// ============================================================ Router

const overviewUi = { toast, render: () => { if (location.hash.startsWith('#/panoramica')) render({ keepScroll: true }); } };

const routes = [
  [/^#\/panoramica$/, () => viewOverview(overviewUi), 'panoramica'],
  [/^#\/?$/, viewHome, 'home'],
  [/^#\/sessione$/, viewSession, 'session'],
  [/^#\/riepilogo\/(.+)$/, viewSummary, 'home'],
  [/^#\/storico$/, viewHistory, 'storico'],
  [/^#\/storico\/muscoli$/, viewMuscles, 'storico'],
  [/^#\/storico\/sessione\/(.+)$/, viewSessionDetail, 'storico'],
  [/^#\/storico\/esercizio\/(.+)$/, viewExercise, 'storico'],
  [/^#\/impostazioni$/, viewSettings, 'impostazioni'],
  [/^#\/impostazioni\/schede$/, viewTemplates, 'impostazioni'],
  [/^#\/impostazioni\/esercizi$/, viewExerciseSettings, 'impostazioni'],
  [/^#\/impostazioni\/palestre$/, viewGyms, 'impostazioni'],
  [/^#\/impostazioni\/scheda\/(.+)$/, viewTemplateEdit, 'impostazioni'],
];

function render({ keepScroll = false } = {}) {
  const prevScroller = app.querySelector('.sess-scroll');
  const y = prevScroller ? prevScroller.scrollTop : window.scrollY;
  const atBottom = prevScroller && prevScroller.scrollTop >= prevScroller.scrollHeight - prevScroller.clientHeight - 4;
  const hash = location.hash || '#/';
  let view = viewHome, tab = 'home', args = [];
  for (const [re, fn, t] of routes) {
    const m = hash.match(re);
    if (m) { view = fn; tab = t; args = m.slice(1).map(decodeURIComponent); break; }
  }
  document.body.classList.toggle('in-session', tab === 'session');
  document.body.classList.toggle('in-overview', tab === 'panoramica');
  syncWakeLock(tab === 'session');
  for (const a of document.querySelectorAll('#tabbar a')) {
    a.classList.toggle('active', a.dataset.tab === tab);
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    if (a.dataset.tab === 'impostazioni') {
      a.classList.toggle('dot', backupOld());
      a.setAttribute('aria-label', backupOld() ? 'Impostazioni, backup da rifare' : 'Impostazioni');
    }
  }
  const nodes = [view(...args)].flat(Infinity).filter(Boolean);
  if (tab === 'session') {
    // The session screen never scrolls the page: only the list area scrolls and the input
    // panel is a normal block at the bottom. Fixed elements in iOS Home Screen apps drift
    // when the page itself scrolls or bounces.
    const panel = nodes.find((n) => n.classList?.contains('panel'));
    const head = nodes.find((n) => n.classList?.contains('sess-head'));
    const scroller = h('div', { class: 'sess-scroll' }, nodes.filter((n) => n !== panel && n !== head));
    app.replaceChildren(...(head ? [head] : []), scroller, ...(panel ? [panel] : []));
    // Stay pinned to the bottom if the list was scrolled all the way down (new sets appear there).
    scroller.scrollTop = !keepScroll ? 0 : atBottom ? scroller.scrollHeight : y;
  } else {
    app.replaceChildren(...nodes);
    window.scrollTo(0, keepScroll ? y : 0);
  }
  fitPanelPadding();
}

// Going back returns to where the page was scrolled; going forward starts from the top.
const navStack = [location.hash || '#/'];
const scrollAt = new Map();
function navigate() {
  const to = location.hash || '#/', from = navStack.at(-1);
  if (!document.body.classList.contains('in-session')) scrollAt.set(from, window.scrollY);
  const back = navStack.length > 1 && navStack.at(-2) === to;
  if (back) navStack.pop(); else if (to !== from) navStack.push(to);
  chartMetric = 'e1rm';
  render();
  if (back && !document.body.classList.contains('in-session')) window.scrollTo(0, scrollAt.get(to) ?? 0);
}

const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };

// ============================================================ Home

function viewHome() {
  if (D.isEmpty()) return viewWelcome();
  const gymId = currentGymId();
  const active = activeSession();
  const out = [h('h1', null, 'Allena'), gymSeg()];

  if (active) {
    out.push(h('div', { class: 'banner go' },
      h('div', { class: 'grow' }, h('b', null, 'Sessione in corso'), h('div', { class: 'small muted' },
        `${active.templateName} · iniziata alle ${new Date(active.startedAt).toLocaleTimeString('it-CH', { hour: '2-digit', minute: '2-digit' })}`)),
      h('button', { class: 'btn primary', onclick: () => go('#/sessione') }, 'Riprendi')));
  }

  const last = S.meta.lastBackupAt;
  if (S.sessions.size && daysSince(last) >= BACKUP_WARN_DAYS) {
    out.push(h('div', { class: 'banner warn' },
      h('div', { class: 'grow small' }, h('b', null, 'Backup: '), last ? `ultimo ${relDays(last)}` : 'non hai ancora fatto un backup'),
      h('button', { class: 'btn small', onclick: doBackup }, 'Backup ora')));
  }

  const tpls = D.templatesOf(gymId);
  if (!tpls.length) out.push(h('div', { class: 'empty-state' }, 'Nessuna scheda per questa palestra. Creane una in Impostazioni › Schede.'));
  for (const t of tpls) {
    const done = D.sessionsSorted().filter((s) => s.finishedAt);
    const lastSess = done.find((s) => s.templateId === t.id);
    const other = done.find((s) => kindOf(s) === kindOf({ templateName: t.name }));   // same kind of workout, any gym
    const elsewhere = other && other.gymId !== gymId && other.startedAt > (lastSess?.startedAt ?? 0);
    out.push(h('button', { class: 'template-btn', onclick: () => startSession(t) },
      h('span', null, t.name, h('small', null,
        `${t.items.length} esercizi · ${elsewhere ? `ultima ${fmtDate(other.startedAt)} a ${gymName(other.gymId)}` : lastSess ? 'ultima ' + fmtDate(lastSess.startedAt) : 'mai fatta'}`)),
      h('span', { class: 'chev' })));
  }
  out.push(h('button', { class: 'btn ghost block', onclick: () => startSession(null) }, '+ Sessione libera'));
  return out;
}

function viewWelcome() {
  return [
    h('h1', null, 'Gym Log'),
    h('p', { class: 'muted' }, 'Registra peso e ripetizioni di ogni serie, vedi cosa hai fatto l\'ultima volta e tieni lo storico completo. I dati restano su questo telefono: fai un backup ogni tanto.'),
    h('div', { class: 'stack' },
      h('button', { class: 'btn primary big block', onclick: pickImportFile }, 'Importa un backup (.json)'),
      h('button', { class: 'btn big block', onclick: startFromScratch }, 'Inizia da zero')),
  ];
}

async function startFromScratch() {
  const gym = { id: uid(), name: 'Palestra', order: 0 };
  const ops = [{ store: 'gyms', put: gym }];
  ['Push', 'Pull', 'Legs'].forEach((name, i) => ops.push({ store: 'templates', put: { id: uid(), gymId: gym.id, name, order: i, items: [] } }));
  ops.push({ store: 'meta', put: { key: 'currentGymId', value: gym.id } });
  await D.write(ops);
  toast('Fatto. Aggiungi gli esercizi in Impostazioni › Schede.');
  render();
}

async function startSession(template) {
  const active = activeSession();
  if (active) {
    if (template && active.templateId === template.id) return go('#/sessione');
    if (!confirm(`Hai una sessione in corso (${active.templateName}). Terminarla e iniziarne una nuova?`)) return;
    await closeSession(active, { endAt: forgottenSince(active) });
  }
  const sess = {
    id: uid(), gymId: currentGymId(), templateId: template?.id ?? null,
    templateName: template?.name ?? 'Sessione libera', startedAt: Date.now(), finishedAt: null,
    items: (template?.items ?? []).map((i) => ({ ...i })), cur: 0, note: '',
  };
  await D.write([{ store: 'sessions', put: sess }, { store: 'meta', put: { key: 'activeSessionId', value: sess.id } }]);
  draft = null;
  go('#/sessione');
}

// Finishes a session; deletes it if no sets were logged. Returns true if it was kept.
async function closeSession(sess, { saveToTemplate = false, endAt = null } = {}) {
  const sets = D.setsOf(sess.id);
  const ops = [{ store: 'meta', del: 'activeSessionId' }];
  if (!sets.length) {
    ops.push({ store: 'sessions', del: sess.id });
  } else {
    ops.push({ store: 'sessions', put: { ...sess, finishedAt: endAt ?? Date.now() } });
    const tpl = S.templates.get(sess.templateId);
    if (saveToTemplate && tpl) ops.push({ store: 'templates', put: { ...tpl, items: sess.items.map((i) => ({ ...i })) } });
  }
  await D.write(ops);
  return sets.length > 0;
}

// A session whose last set is more than an hour old was probably never closed.
// Returns the time of that set, or null.
const FORGOTTEN_AFTER = 60 * 60 * 1000;
function forgottenSince(sess) {
  const last = restStart(sess);
  return last && Date.now() - last > FORGOTTEN_AFTER ? last : null;
}

const fmtWhen = (ts) => `${new Date(ts).toDateString() === new Date().toDateString() ? '' : `${fmtDate(ts)}, `}${new Date(ts).toLocaleTimeString('it-CH', { hour: '2-digit', minute: '2-digit' })}`;

// On opening the app: offer to close a forgotten session at the time of its last set. Asked once per last set.
let forgottenAsked = null;
function askForgotten() {
  const sess = activeSession();
  const end = sess && forgottenSince(sess);
  if (!end || forgottenAsked === end || document.querySelector('.backdrop')) return;
  forgottenAsked = end;
  sheet((close) => [
    h('h2', null, 'Sessione ancora aperta'),
    h('p', { class: 'muted' }, `${sess.templateName}, ultima serie: ${fmtWhen(end)}. Vuoi chiuderla a quell'ora? Così la durata resta corretta.`),
    h('div', { class: 'stack' },
      h('button', { class: 'btn primary block', onclick: async () => {
        close();
        const now = activeSession();
        if (now?.id !== sess.id) return;
        await closeSession(now, { endAt: end });
        draft = null;
        go(`#/riepilogo/${sess.id}`);
      } }, `Chiudi all'ultima serie`),
      h('button', { class: 'btn block', onclick: close }, 'Continua l\'allenamento')),
  ]);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) askForgotten(); });

// ============================================================ Session

function prefill(ex, today, last, sugg, kind = null) {
  const n = today.length;
  const ni = nextIndex(sugg ?? last?.sets ?? [], today, kind);
  if (sugg && sugg[ni]) {
    const s = sugg[ni];
    // Different suggested weight (higher or lower): keep last time's weight/reps as the default and offer the
    // new one as a tappable hint in the weight field (see sessionPanel).
    if (s.kind === 'work' && (s.action === 'up' || s.action === 'down') && s.from && !sameW(s.from.weight, s.weight)) {
      return { kind: s.kind, weight: s.from.weight, reps: s.from.reps, base: { weight: s.from.weight, reps: s.from.reps }, up: { weight: s.weight, reps: s.reps } };
    }
    return { kind: s.kind, weight: s.weight, reps: s.reps };
  }
  if (!isTB(ex) && last?.sets[ni]) {
    const s = last.sets[ni];
    return { kind: s.kind, weight: s.weight, reps: s.reps };
  }
  if (n) {
    const s = today[n - 1];
    return { kind: 'work', weight: s.weight, reps: s.reps };
  }
  return { kind: 'work', weight: null, reps: ex.repMax ?? DEFAULT_EX.repMax };
}

function viewSession() {
  const sess = activeSession();
  if (!sess) { setTimeout(() => go('#/'), 0); return h('div'); }

  const head = h('div', { class: 'sess-head' },
    h('span', { class: 'title grow' }, sess.templateName),
    restTimer(sess),
    h('button', { class: 'icon-btn', 'aria-label': 'Elenco esercizi', title: 'Elenco esercizi', onclick: () => openSessionList(sess) }, icon('list')),
    h('button', { class: 'btn small danger', onclick: () => openFinish(sess) }, 'Termina'));

  if (!sess.items.length) {
    return [head, h('div', { class: 'empty-state' },
      h('p', null, 'Nessun esercizio in questa sessione.'),
      h('button', { class: 'btn primary', onclick: () => addExerciseToSession(sess) }, '+ Aggiungi esercizio'))];
  }

  const idx = Math.min(Math.max(sess.cur || 0, 0), sess.items.length - 1);
  const item = sess.items[idx];
  const ex = S.exercises.get(item.exerciseId);
  if (!ex) return [head, h('div', { class: 'empty-state' }, 'Esercizio non trovato. Rimuovilo dall\'elenco.')];

  const today = D.setsOf(sess.id, ex.id);
  const [last, prev] = D.historyOf(ex.id, sess.id);
  const sugg = suggestFor(ex, last?.sets, today, prev?.sets);
  const key = `${sess.id}|${ex.id}|${today.length}`;
  if (!draft || draft.key !== key) draft = { key, ...prefill(ex, today, last, sugg) };
  // Switching between warm-up and working set loads the set planned for that kind, unless the values were changed by hand.
  const auto = draft.auto ??= { weight: draft.weight, reps: draft.reps };
  const switchKind = (kind) => {
    if (kind === draft.kind) return;
    const touched = draft.weight !== auto.weight || draft.reps !== auto.reps;
    const p = prefill(ex, today, last, sugg, kind);
    draft = !touched && p.kind === kind ? { key, ...p } : { ...draft, kind };
    render({ keepScroll: true });
  };

  const lastSets = last?.sets ?? [];
  const done = isDone(ex, sugg, today, lastSets);
  const target = done ? -1 : nextIndex(sugg ?? lastSets, today, draft.kind);
  const todayRoles = rolesOf(ex, today);
  // Straight sets: the hint is about the sets still to do, not the ones already done today.
  const workDone = workSets(today).length;
  let k = 0;
  const left = isTB(ex) ? sugg : sugg?.filter((p) => p.kind === 'warmup' || k++ >= workDone);

  const content = [
    head,
    item.optional ? h('span', { class: 'opt-badge' }, 'Facoltativo') : null,
    h('button', { class: 'ex-name ex-name-btn', 'aria-label': `${ex.name}: opzioni esercizio`, onclick: () => openExerciseMenu(sess, idx) },
      h('span', null, ex.name), h('span', { class: 'ex-chev' }, icon('chevron', 22))),
    ex.setupNote ? h('button', { class: 'note-chip setup', onclick: () => editExercise(ex) }, '⚙︎ ', ex.setupNote) : null,
    ex.nextNote ? h('button', { class: 'note-chip next', onclick: () => editExercise(ex) }, '→ ', ex.nextNote) : null,
    !done ? progressCard(ex, left, { collapsible: true }) : null,
    h('h3', null, last ? `Ultima volta · ${fmtDate(last.session.startedAt)}` : 'Ultima volta'),
    lastSets.length
      ? h('ul', { class: 'sets' }, planRows(ex, sugg, lastSets, target))
      : h('div', { class: 'sets' }, h('div', { class: 'empty' }, 'Nessuno storico per questo esercizio.')),
    h('h3', null, 'Oggi'),
    today.length
      ? h('ul', { class: 'sets' }, today.map((s, i) => setRow(s, i, { onTap: () => editSet(s), role: todayRoles[i] })))
      : h('div', { class: 'sets' }, h('div', { class: 'empty' }, 'Nessuna serie ancora.')),
  ];

  return [...content, sessionPanel(sess, idx, ex, today, done, switchKind)];
}

function sessionPanel(sess, idx, ex, today, done, switchKind) {
  const inc = ex.increment || DEFAULT_EX.increment;
  const wInput = h('input', {
    type: 'text', inputmode: 'decimal', value: draft.weight == null ? '' : fmtW(draft.weight), placeholder: '0',
    'aria-label': 'Peso in kg', oninput: (e) => { draft.weight = parseNum(e.target.value); syncUp(); },
  });
  // Hint with the suggested new weight; tap to apply it. Reps follow the weight: the suggested
  // reps when the weight is the suggested one, last time's reps when it is back to last time's weight.
  const up = draft.up;
  const upBtn = up ? h('button', {
    class: 'up-hint', 'aria-label': `Usa il peso suggerito ${fmtW(up.weight)} kg`,
    onclick: () => { draft.weight = up.weight; wInput.value = fmtW(up.weight); syncUp(); },
  }, `→ ${fmtW(up.weight)}`) : null;
  function syncUp() {
    if (!up) return;
    const w = draft.weight ?? 0;
    const target = sameW(w, up.weight) ? up : sameW(w, draft.base.weight) ? draft.base : null;
    if (target && draft.reps !== target.reps) { draft.reps = target.reps; rInput.value = target.reps; }
    const hidden = sameW(w, up.weight);
    upBtn.style.display = hidden ? 'none' : '';
    wInput.classList.toggle('has-up', !hidden);   // text re-centres once the hint is gone
  }
  const rInput = h('input', {
    type: 'text', inputmode: 'numeric', value: draft.reps ?? '', placeholder: '0',
    'aria-label': 'Ripetizioni', oninput: (e) => { draft.reps = parseNum(e.target.value); },
  });
  if (up) syncUp();
  const step = (field, delta, input) => {
    const cur = draft[field] ?? 0;
    const next = Math.max(0, Math.round((cur + delta) * 100) / 100);
    draft[field] = next;
    input.value = fmtW(next);
    if (field === 'weight') syncUp();
  };
  const isLast = idx >= sess.items.length - 1;
  const goTo = async (n) => {
    if (n < 0 || n >= sess.items.length) return;
    await D.put('sessions', { ...sess, cur: n });
    render();
  };
  const move = (d) => goTo(idx + d);
  const next = nextTodo(sess, idx);

  return h('div', { class: 'panel' }, h('div', { class: 'panel-inner' },
    h('div', { class: 'nav' },
      h('button', { class: 'btn', disabled: idx === 0, 'aria-label': 'Esercizio precedente', onclick: () => move(-1) }, '‹'),
      seg([{ value: 'warmup', label: 'Avv.', cls: 'warm' }, { value: 'work', label: 'Lavoro', cls: 'work' }],
        draft.kind, switchKind, 'kind'),
      h('button', { class: 'btn', disabled: isLast, 'aria-label': 'Esercizio successivo', onclick: () => move(1) }, '›')),
    h('div', { class: 'stepper' },
      h('button', { onclick: () => step('weight', -inc, wInput), 'aria-label': `meno ${inc} kg` }, '−'),
      h('div', { class: 'field' }, wInput, upBtn, h('span', { class: 'unit' }, 'kg')),
      h('button', { onclick: () => step('weight', inc, wInput), 'aria-label': `più ${inc} kg` }, '+')),
    h('div', { class: 'stepper' },
      h('button', { onclick: () => step('reps', -1, rInput), 'aria-label': 'meno una ripetizione' }, '−'),
      h('div', { class: 'field' }, rInput, h('span', { class: 'unit' }, 'rip')),
      h('button', { onclick: () => step('reps', 1, rInput), 'aria-label': 'più una ripetizione' }, '+')),
    done ? [
      h('button', { class: 'log-btn secondary', onclick: once(() => logSet(sess, ex)) }, `+ Serie extra (${today.length + 1})`),
      next < 0
        ? h('button', { class: 'log-btn', onclick: once(() => openFinish(sess)) }, 'Termina allenamento ✓')
        : h('button', { class: 'log-btn next', onclick: once(() => goTo(next)) },
          h('span', { class: 'next-label' }, sess.items[next].optional ? 'Prossimo · facoltativo' : next < idx ? 'Ancora da fare' : 'Prossimo esercizio'), h('span', { class: 'next-name' }, exName(sess.items[next].exerciseId), ' ›')),
    ] : h('button', { class: 'log-btn', onclick: once(() => logSet(sess, ex)) }, `✓ Registra serie ${today.length + 1}`),
  ));
}

// The exercise to propose next: the first one without working sets after this one, then, from the top of the
// list, the ones skipped on the way (a machine was taken). Skipped optional ones are not proposed again. -1 = none left.
function nextTodo(sess, idx) {
  const todo = (it) => !D.setsOf(sess.id, it.exerciseId).some((s) => s.kind !== 'warmup');
  const after = sess.items.findIndex((it, i) => i > idx && todo(it));
  return after >= 0 ? after : sess.items.findIndex((it, i) => i < idx && !it.optional && todo(it));
}

// The big button changes meaning as soon as a set is saved: a second tap within this time is the same tap twice.
const TAP_GAP = 600;
let tapBusy = false, tapAt = 0;
const once = (fn) => async () => {
  if (tapBusy || performance.now() - tapAt < TAP_GAP) return;
  tapBusy = true;
  try { await fn(); } finally { tapBusy = false; tapAt = performance.now(); }
};

async function logSet(sess, ex) {
  const reps = Math.round(draft.reps ?? 0);
  if (!(reps > 0)) return toast('Inserisci le ripetizioni');
  const set = {
    id: uid(), sessionId: sess.id, exerciseId: ex.id, kind: draft.kind,
    weight: draft.weight ?? 0, reps, note: '', ts: Date.now(),
  };
  try { await D.put('sets', set); } catch { return toast('Non salvata, riprova', null, 5000); }   // the values stay in the fields
  draft = null;
  timerMode = 'rest';
  render({ keepScroll: true });
  toast(`Registrata: ${fmtSet(set)}`, { label: 'Annulla', fn: async () => { await D.del('sets', set.id); draft = null; render({ keepScroll: true }); } }, 4000);
}

function editSet(set) {
  let kind = set.kind;
  sheet((close) => {
    const w = h('input', { class: 'input', type: 'text', inputmode: 'decimal', value: fmtW(set.weight) });
    const r = h('input', { class: 'input', type: 'text', inputmode: 'numeric', value: set.reps });
    const n = h('input', { class: 'input', type: 'text', value: set.note || '', placeholder: 'es. dropset, cedimento, +1' });
    const kindBox = h('div');
    const drawKind = () => kindBox.replaceChildren(seg(
      [{ value: 'warmup', label: 'Avvicinamento', cls: 'warm' }, { value: 'work', label: 'Lavoro', cls: 'work' }],
      kind, (v) => { kind = v; drawKind(); }, 'kind'));
    drawKind();
    return [
      h('h2', null, `Modifica serie · ${exName(set.exerciseId)}`),
      kindBox,
      h('div', { class: 'grid2' },
        h('label', null, h('span', { class: 'field-label' }, 'Peso (kg)'), w),
        h('label', null, h('span', { class: 'field-label' }, 'Ripetizioni'), r)),
      h('label', null, h('span', { class: 'field-label' }, 'Nota'), n),
      h('div', { class: 'actions' },
        h('button', { class: 'btn danger', onclick: async () => {
          if (!confirm('Eliminare questa serie?')) return;
          await D.del('sets', set.id); close(); draft = null; render({ keepScroll: true });
        } }, 'Elimina'),
        h('button', { class: 'btn primary', onclick: async () => {
          const reps = Math.round(parseNum(r.value) ?? 0);
          if (!(reps > 0)) return toast('Ripetizioni non valide');
          await D.put('sets', { ...set, kind, weight: parseNum(w.value) ?? 0, reps, note: n.value.trim() });
          close(); draft = null; render({ keepScroll: true });
        } }, 'Salva')),
    ];
  });
}

function openExerciseMenu(sess, idx) {
  const item = sess.items[idx];
  const ex = S.exercises.get(item.exerciseId);
  sheet((close) => [
    h('h2', null, ex.name),
    h('div', { class: 'stack' },
      h('button', { class: 'btn block', onclick: () => { close(); editExercise(ex); } }, 'Note, range e incremento'),
      h('button', { class: 'btn block', onclick: () => { close(); go(`#/storico/esercizio/${ex.id}`); } }, 'Storico completo'),
      h('button', { class: 'btn block', onclick: () => {
        close();
        pickExercise(sess.gymId, { exclude: sess.items.map((i) => i.exerciseId), title: `Sostituisci ${ex.name}` }, async (newId) => {
          const items = sess.items.map((it, i) => (i === idx ? { ...it, exerciseId: newId } : it));
          await D.put('sessions', { ...sess, items });
          draft = null; render();
        });
      } }, 'Sostituisci con un altro esercizio'),
      h('button', { class: 'btn danger block', onclick: () => { close(); removeFromSession(sess, idx); } }, 'Rimuovi da questa sessione')),
  ]);
}

async function removeFromSession(sess, idx) {
  const exId = sess.items[idx].exerciseId;
  const n = D.setsOf(sess.id, exId).length;
  const msg = n
    ? `${exName(exId)} ha ${n} serie registrate oggi. Rimuoverlo dall'elenco? Le serie restano nello storico.`
    : `Rimuovere ${exName(exId)} da questa sessione?`;
  if (!confirm(msg)) return;
  const items = sess.items.filter((_, i) => i !== idx);
  await D.put('sessions', { ...sess, items, cur: Math.min(sess.cur, Math.max(items.length - 1, 0)) });
  draft = null;
  render();
}

function addExerciseToSession(sess, after = null) {
  pickExercise(sess.gymId, { exclude: sess.items.map((i) => i.exerciseId), title: 'Aggiungi esercizio' }, async (exId) => {
    const fresh = S.sessions.get(sess.id);
    const items = [...fresh.items];
    const pos = after == null ? items.length : after + 1;
    items.splice(pos, 0, { exerciseId: exId, optional: false });
    await D.put('sessions', { ...fresh, items, cur: pos });
    draft = null;
    render();
  });
}

function openSessionList(sess0) {
  sheet((close) => {
    const box = h('div');
    const draw = () => {
      const sess = S.sessions.get(sess0.id);
      const moveItem = async (i, d) => {
        const items = [...sess.items];
        const j = i + d;
        if (j < 0 || j >= items.length) return;
        [items[i], items[j]] = [items[j], items[i]];
        let cur = sess.cur;
        if (cur === i) cur = j; else if (cur === j) cur = i;
        await D.put('sessions', { ...sess, items, cur });
        draw();
      };
      box.replaceChildren(
        h('h2', null, 'Esercizi della sessione'),
        h('p', { class: 'small muted' }, 'Tocca un esercizio per andarci. Usa le frecce per cambiare l\'ordine.'),
        h('ul', { class: 'list' }, sess.items.map((it, i) => {
          const n = D.setsOf(sess.id, it.exerciseId).length;
          return h('li', null,
            h('div', { class: 'grow', style: 'cursor:pointer', onclick: async () => {
              await D.put('sessions', { ...sess, cur: i }); close(); draft = null; render();
            } },
            h('div', { style: i === sess.cur ? 'font-weight:800;color:var(--accent)' : 'font-weight:600' }, exName(it.exerciseId)),
            h('div', { class: `small ${n || it.optional ? 'muted' : 'todo'}` }, it.optional ? h('span', { class: 'pill opt', style: 'margin-right:6px' }, 'facoltativo') : null, n ? `${n} serie fatte` : 'da fare')),
            h('button', { class: 'icon-btn', disabled: i === 0, 'aria-label': 'Su', onclick: () => moveItem(i, -1) }, '↑'),
            h('button', { class: 'icon-btn', disabled: i === sess.items.length - 1, 'aria-label': 'Giù', onclick: () => moveItem(i, 1) }, '↓'));
        })),
        h('div', { class: 'stack', style: 'margin-top:14px' },
          h('button', { class: 'btn block', onclick: () => { close(); addExerciseToSession(sess, sess.cur); } }, '+ Aggiungi esercizio'),
          h('button', { class: 'btn danger block', onclick: async () => {
            const n = D.setsOf(sess.id).length;
            if (!confirm(n ? `Eliminare la sessione e le sue ${n} serie? Non si può annullare.` : 'Annullare questa sessione?')) return;
            const ops = D.setsOf(sess.id).map((s) => ({ store: 'sets', del: s.id }));
            ops.push({ store: 'sessions', del: sess.id }, { store: 'meta', del: 'activeSessionId' });
            await D.write(ops);
            close(); go('#/');
          } }, 'Elimina sessione')));
    };
    draw();
    return box;
  });
  // re-render the screen underneath when the sheet closes (order may have changed)
  const obs = new MutationObserver(() => {
    if (!document.querySelector('.backdrop')) { obs.disconnect(); draft = null; render({ keepScroll: true }); }
  });
  obs.observe(document.body, { childList: true });
}

function openFinish(sess) {
  const sets = D.setsOf(sess.id);
  const tpl = S.templates.get(sess.templateId);
  const orderChanged = tpl && JSON.stringify(tpl.items.map((i) => i.exerciseId)) !== JSON.stringify(sess.items.map((i) => i.exerciseId));
  let saveToTemplate = false;
  const end = forgottenSince(sess);
  const finish = async (endAt) => {
    const kept = await closeSession(sess, { saveToTemplate, endAt });
    draft = null;
    go(kept ? `#/riepilogo/${sess.id}` : '#/');
  };
  const skippedNames = sess.items.filter((it) => !it.optional && !D.setsOf(sess.id, it.exerciseId).length).map((it) => exName(it.exerciseId));
  sheet((close) => [
    h('h2', null, 'Terminare la sessione?'),
    sets.length
      ? h('p', { class: 'muted' }, `${new Set(sets.map((s) => s.exerciseId)).size} esercizi · ${workSets(sets).length} serie di lavoro · ${Math.round(volume(sets))} kg di volume`)
      : h('p', { class: 'muted' }, 'Non hai registrato nessuna serie: la sessione verrà eliminata.'),
    sets.length && skippedNames.length ? h('p', { class: 'small todo' }, `Ancora da fare: ${skippedNames.join(', ')}.`) : null,
    orderChanged && sets.length ? h('label', { class: 'check' },
      h('input', { type: 'checkbox', onchange: (e) => { saveToTemplate = e.target.checked; } }),
      h('span', null, `Salva questo elenco e ordine nella scheda «${tpl.name}»`)) : null,
    end ? h('p', { class: 'small muted' }, `Ultima serie: ${fmtWhen(end)}. Chiudendo a quell'ora la durata resta corretta.`) : null,
    end ? h('div', { class: 'stack' },
      h('button', { class: 'btn primary block', onclick: () => { close(); finish(end); } }, `Chiudi all'ultima serie`),
      h('button', { class: 'btn block', onclick: () => { close(); finish(null); } }, 'Chiudi adesso'),
      h('button', { class: 'btn ghost block', onclick: close }, 'Continua'))
      : h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: close }, 'Continua'),
        h('button', { class: 'btn primary', onclick: () => { close(); finish(null); } }, 'Termina')),
  ]);
}

function viewSummary(id) {
  const sess = S.sessions.get(id);
  if (!sess) return viewHome();
  const sets = D.setsOf(id);
  const last = S.meta.lastBackupAt;
  const row = allRows().find((r) => r.session.id === id);
  const mins = row.minutes == null ? null : Math.max(1, Math.round(row.minutes));
  const dur = mins == null ? '–' : mins >= 60 ? `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}` : `${mins} min`;

  // Per exercise: first working set today against last time, the same rule as in the Storico.
  const rows = [];
  const better = row.up;
  for (const it of sess.items) {
    const ex = S.exercises.get(it.exerciseId), r = row.rows.find((x) => x.exId === it.exerciseId);
    if (!ex || !r) continue;
    rows.push(h('li', null, cmpMark(r.cmp),
      h('div', { class: 'grow' }, h('div', { class: 'ttl' }, ex.name, row.recs.has(ex.id) ? recPill('record') : null),
        h('div', { class: 'small muted' }, r.prev ? `${r.cmp === 'reset' ? 'Peso scalato: ' : ''}${fmtSet(r.first)}, prima ${fmtSet(r.prev)}` : `${fmtSet(r.first)}, prima volta`))));
  }
  const skipped = sess.items.filter((it) => !it.optional && !D.setsOf(id, it.exerciseId).length).map((it) => exName(it.exerciseId));
  const headline = better ? `${better} ${better === 1 ? 'esercizio migliorato' : 'esercizi migliorati'} rispetto all'ultima volta 💪` : 'Allenamento registrato. Costanza prima di tutto.';

  return [
    h('h1', null, 'Ottimo lavoro!'),
    h('p', { class: 'muted' }, `${sess.templateName} · ${fmtDateLong(sess.startedAt)}`),
    h('div', { class: `card summary-headline${better ? ' up' : ''}` }, headline),
    h('div', { class: 'stats' },
      h('div', { class: 'card' }, h('b', null, dur), h('span', null, 'durata')),
      h('div', { class: 'card' }, h('b', null, new Set(sets.map((s) => s.exerciseId)).size), h('span', null, 'esercizi')),
      h('div', { class: 'card' }, h('b', null, workSets(sets).length), h('span', null, 'serie di lavoro')),
      h('div', { class: 'card' }, h('b', null, row.recs.size), h('span', null, 'record'))),
    rows.length ? [h('h3', null, 'Esercizi'), h('ul', { class: 'list' }, rows)] : null,
    skipped.length ? h('p', { class: 'small muted' }, `Non fatti: ${skipped.join(', ')}.`) : null,
    h('div', { class: 'card stack' },
      h('div', null, h('b', null, 'Backup'), h('div', { class: 'small muted' }, `Ultimo backup: ${relDays(last)}. Salva il file in File › iCloud Drive.`)),
      h('button', { class: 'btn primary big block', onclick: doBackup }, 'Backup ora')),
    h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn block', onclick: () => go('#/') }, 'Torna alla Home')),
  ];
}

// ============================================================ Exercises

function pickExercise(gymId, { exclude = [], title }, onPick) {
  sheet((close) => {
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Cerca o scrivi un nome nuovo…' });
    const list = h('ul', { class: 'list', style: 'margin-top:10px' });
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      const items = D.exercisesOf(gymId).filter((e) => !exclude.includes(e.id) && (!q || e.name.toLowerCase().includes(q)));
      const row = (e) => h('li', { class: 'tap', onclick: () => { close(); onPick(e.id); } }, h('span', { class: 'grow' }, e.name));
      const rows = q ? items.map(row)
        : byMuscle(items).flatMap(([k, list]) => [h('li', { class: 'list-head' }, MUSCLE_LABEL[k]), ...list.map(row)]);
      if (q && !D.exercisesOf(gymId).some((e) => e.name.toLowerCase() === q)) {
        rows.unshift(h('li', { class: 'tap', onclick: async () => {
          const ex = { id: uid(), gymId, name: search.value.trim(), muscle: guessMuscle(search.value.trim()), ...DEFAULT_EX, setupNote: '', nextNote: '', archived: false, createdAt: Date.now() };
          await D.put('exercises', ex);
          close(); onPick(ex.id);
        } }, h('b', { style: 'color:var(--accent)' }, `+ Nuovo esercizio: «${search.value.trim()}»`)));
      }
      if (!rows.length) rows.push(h('li', { class: 'muted' }, 'Scrivi il nome per creare un esercizio.'));
      list.replaceChildren(...rows);
    };
    search.addEventListener('input', draw);
    draw();
    return [h('h2', null, title), search, list];
  });
}

function editExercise(ex, { showArchive = false } = {}) {
  sheet((close) => {
    const name = h('input', { class: 'input', value: ex.name });
    const muscle = h('select', { class: 'input' }, MUSCLES.map(([k, l]) => h('option', { value: k }, l)));
    muscle.value = muscleOf(ex);
    const rmin = h('input', { class: 'input', inputmode: 'numeric', value: ex.repMin ?? '' });
    const rmax = h('input', { class: 'input', inputmode: 'numeric', value: ex.repMax ?? '' });
    const inc = h('input', { class: 'input', inputmode: 'decimal', value: fmtW(ex.increment ?? DEFAULT_EX.increment) });
    const setup = h('textarea', { class: 'input', placeholder: 'es. schienale 6, sedile basso' }, ex.setupNote || '');
    const next = h('textarea', { class: 'input', placeholder: 'es. provare 17,5 kg' }, ex.nextNote || '');
    const rest0 = restTarget(ex);
    const restLo = h('input', { class: 'input', inputmode: 'numeric', value: rest0[0] });
    const restHi = h('input', { class: 'input', inputmode: 'numeric', value: rest0[1] });
    let archived = !!ex.archived;
    let scheme = isTB(ex) ? 'topBackoff' : 'straight';
    const bo0 = backoffOf(ex);
    const boPct = h('input', { class: 'input', inputmode: 'decimal', value: fmtW(bo0.pct) });
    const boSets = h('input', { class: 'input', inputmode: 'numeric', value: bo0.sets });
    const boMin = h('input', { class: 'input', inputmode: 'numeric', value: bo0.repMin });
    const boMax = h('input', { class: 'input', inputmode: 'numeric', value: bo0.repMax });
    const lblMin = h('span', { class: 'field-label' });
    const lblMax = h('span', { class: 'field-label' });
    const boBox = h('div', { class: 'bo-box' },
      h('div', { class: 'grid2' },
        h('label', null, h('span', { class: 'field-label' }, '% scarico back-off'), boPct),
        h('label', null, h('span', { class: 'field-label' }, 'N. back-off'), boSets)),
      h('div', { class: 'grid2' },
        h('label', null, h('span', { class: 'field-label' }, 'Rip. min back-off'), boMin),
        h('label', null, h('span', { class: 'field-label' }, 'Rip. max back-off'), boMax)),
      h('p', { class: 'small muted', style: 'margin:8px 0 0' }, 'La prima serie di lavoro è la top; le back-off usano il peso della top di oggi meno la percentuale, arrotondato all\'incremento.'));
    const schemeBox = h('div');
    const drawScheme = () => {
      const tb = scheme === 'topBackoff';
      lblMin.textContent = tb ? 'Top: rip. min' : 'Rip. min';
      lblMax.textContent = tb ? 'Top: rip. max' : 'Rip. max';
      boBox.hidden = !tb;
      schemeBox.replaceChildren(seg([{ value: 'straight', label: 'Serie dritte' }, { value: 'topBackoff', label: 'Top + back-off' }],
        scheme, (v) => { scheme = v; drawScheme(); }));
    };
    drawScheme();
    return [
      h('h2', null, 'Esercizio'),
      h('label', null, h('span', { class: 'field-label' }, 'Nome'), name),
      h('label', null, h('span', { class: 'field-label' }, 'Gruppo muscolare'), muscle),
      h('span', { class: 'field-label' }, 'Schema'),
      schemeBox,
      h('div', { class: 'grid3' },
        h('label', null, lblMin, rmin),
        h('label', null, lblMax, rmax),
        h('label', null, h('span', { class: 'field-label' }, 'Incremento kg'), inc)),
      boBox,
      h('div', { class: 'grid2' },
        h('label', null, h('span', { class: 'field-label' }, 'Recupero min (secondi)'), restLo),
        h('label', null, h('span', { class: 'field-label' }, 'Recupero max (secondi)'), restHi)),
      h('label', null, h('span', { class: 'field-label' }, 'Regolazioni e note fisse'), setup),
      h('label', null, h('span', { class: 'field-label' }, 'Nota per la prossima volta'), next),
      showArchive ? h('label', { class: 'check' },
        h('input', { type: 'checkbox', checked: archived, onchange: (e) => { archived = e.target.checked; } }),
        h('span', null, 'Archiviato (nascosto dagli elenchi, lo storico resta)')) : null,
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: close }, 'Annulla'),
        h('button', { class: 'btn primary', onclick: async () => {
          const n = name.value.trim();
          if (!n) return toast('Il nome non può essere vuoto');
          const min = parseNum(rmin.value), max = parseNum(rmax.value);
          if (min != null && max != null && min > max) return toast('Il minimo supera il massimo');
          const patch = { scheme };
          const lo = Math.round(parseNum(restLo.value) ?? 0), hi = Math.round(parseNum(restHi.value) ?? 0);
          if (lo !== rest0[0] || hi !== rest0[1]) {   // untouched = keep following the default
            if (!(lo > 0 && hi >= lo)) return toast('Recupero non valido');
            patch.restMin = lo; patch.restMax = hi;
          }
          if (scheme === 'topBackoff') {
            const b = { pct: parseNum(boPct.value), sets: Math.round(parseNum(boSets.value) ?? 0), repMin: Math.round(parseNum(boMin.value) ?? 0), repMax: Math.round(parseNum(boMax.value) ?? 0) };
            if (!(b.pct > 0 && b.pct < 100)) return toast('% scarico tra 1 e 99');
            if (!(b.sets >= 1 && b.sets <= 6)) return toast('Back-off: da 1 a 6 serie');
            if (!(b.repMin > 0 && b.repMax >= b.repMin)) return toast('Range back-off non valido');
            if (max == null) return toast('Imposta il range della top');
            patch.backoff = b;
          }
          await D.put('exercises', {
            ...ex, ...patch, name: n, muscle: muscle.value, repMin: min, repMax: max, increment: parseNum(inc.value) || DEFAULT_EX.increment,
            setupNote: setup.value.trim(), nextNote: next.value.trim(), archived,
          });
          close(); render({ keepScroll: true });
        } }, 'Salva')),
    ];
  });
}

// ============================================================ History

const DAY = 86400000;
const dm = (t) => new Date(t).toLocaleDateString('it-CH', { day: 'numeric', month: 'short' });
const num1 = (v) => fmtW(Math.round(v * 10) / 10);
const dayStart = (t) => new Date(t).setHours(0, 0, 0, 0);
const daysAgo = (t) => Math.round((dayStart(Date.now()) - dayStart(t)) / DAY);
const agoText = (t) => { const d = daysAgo(t); return d <= 0 ? 'oggi' : d === 1 ? 'ieri' : `${d} giorni fa`; };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const gymName = (id) => S.gyms.get(id)?.name ?? '';

// The log in the shape of a backup, without the running session: half a workout must not count as a whole one.
const liveData = () => ({
  exportedAt: new Date().toISOString(),
  data: {
    gyms: D.gyms(), exercises: [...S.exercises.values()], templates: [...S.templates.values()],
    sessions: [...S.sessions.values()].filter((s) => s.finishedAt), sets: [...S.sets.values()],
  },
});
const liveAnalysis = (weeks = 4) => analyse(liveData(), weeks, { live: true });
const allRows = () => sessionRows([...S.sessions.values()], indexSets(S.sets.values()), S.exercises);

const CMP = {   // symbol, tone, words for VoiceOver
  up: ['↑', 'up', 'meglio'], same: ['=', '', 'uguale'], reset: ['↓', '', 'peso scalato'], down: ['↓', 'down', 'peggio'], new: ['•', '', 'prima volta'],
};
const cmpMark = (c) => h('span', { class: `cmp ${CMP[c][1]}`, role: 'img', 'aria-label': CMP[c][2] }, CMP[c][0]);
const recPill = (text) => h('span', { class: 'pill pr' }, icon('trophy', 13), text);

const TREND = {   // label, tone
  sale: ['Cresce', 'good'], stabile: ['Stabile', ''], fermo: ['Fermo', 'warn'], calo: ['In calo', 'bad'], pochi: ['Pochi dati', ''], pausa: ['In pausa', ''],
};
const trendTag = (t) => h('span', { class: `ov-tag ${TREND[t][1]}` }, TREND[t][0]);

const noSessions = () => h('div', { class: 'empty-state' }, h('p', null, 'Qui vedrai come stanno andando gli allenamenti, dopo la prima sessione.'),
  h('button', { class: 'btn primary', onclick: () => go('#/') }, 'Vai ad Allena'));

function viewHistory() {
  const body = { andamento: viewTrend, sedute: viewSessions, esercizi: viewExercises }[historyTab]();
  return [h('h1', null, 'Storico'),
    h('div', { style: 'margin-bottom:14px' }, seg([{ value: 'andamento', label: 'Andamento' }, { value: 'sedute', label: 'Sedute' }, { value: 'esercizi', label: 'Esercizi' }],
      historyTab, (v) => { historyTab = v; render(); })),
    body];
}
const openTab = (tab) => { historyTab = tab; render(); };

// ------------------------------------------------------------ Andamento

const cardHead = (title, side) => h('div', { class: 'card-head' }, h('h2', null, title), side ? h('span', { class: 'small muted' }, side) : null);
const moreBtn = (label, onclick) => h('button', { class: 'more-btn', onclick }, label, icon('next', 16));

function viewTrend() {
  const a = liveAnalysis();
  if (!a) return noSessions();
  return [weekCard(a), consistencyCard(a), liftsCard(a), musclesCard(a), durationCard(a)];
}

function weekCard(a) {
  const goal = D.goals().week;
  const week = a.cols.at(-1);
  const n = a.calendar.reduce((t, r) => t + r.cells.at(-1).length, 0);
  const kinds = a.calendar.filter((r) => r.planned).map((r) => ({ kind: r.kind, lastAt: r.lastAt, done: r.lastAt >= week.start }));
  const todo = kinds.filter((k) => !k.done).sort((x, y) => x.lastAt - y.lastAt);
  const oldest = todo.length > 1 || kinds.length === todo.length ? todo[0] : null;
  return h('section', { class: 'card' },
    cardHead('Questa settimana', n >= goal ? 'obiettivo raggiunto' : null),
    h('p', { class: 'hero' }, h('b', null, n), ` di ${goal} sedute`),
    h('ul', { class: 'kinds' }, kinds.map((k) => h('li', { class: k.done ? 'done' : k === oldest ? 'late' : '' },
      h('b', null, k.done ? icon('check', 15) : null, k.kind),
      h('span', null, k.done ? `fatta ${agoText(k.lastAt)}` : agoText(k.lastAt))))));
}

function consistencyCard(a) {
  const goal = D.goals().week;
  const cols = a.cols.slice(-8), from = a.cols.length - cols.length;
  const closed = byWeek(allRows(), Date.now()).filter((w) => !w.open).slice(0, 4);
  const hit = closed.filter((w) => w.count >= goal).length;
  const month = (t) => new Date(t).toLocaleDateString('it-CH', { month: 'short' });
  const grid = `grid-template-columns:44px repeat(${cols.length}, minmax(0, 1fr))`;
  return h('section', { class: 'card tap', onclick: () => openTab('sedute') },
    cardHead('Costanza', `ultime ${cols.length} settimane`),
    h('div', { class: 'ov-cal', style: grid, 'aria-hidden': 'true' }, h('span'), cols.map((c, i) => h('span', { class: 'wk' },
      h('small', null, i === 0 || month(c.start) !== month(cols[i - 1].start) ? month(c.start) : ' '), c.open ? 'ora' : new Date(c.start).getDate()))),
    a.calendar.filter((r) => r.planned).map((r) => h('div', { class: 'ov-cal', style: grid }, h('b', null, r.kind),
      r.cells.slice(from).map((days, i) => h('span', {
        class: `ov-cell ${days.length ? 'on' : cols[i].open ? 'open' : ''}`, role: 'img',
        'aria-label': `${r.kind}, settimana del ${dm(cols[i].start)}: ${days.length ? days.map(fmtDate).join(', ') : cols[i].open ? 'in corso' : 'saltata'}`,
      }, days.length > 1 ? `${days.length}×` : days.length ? icon('check', 14) : cols[i].open ? '' : '–')))),
    h('p', { class: 'small muted foot' }, a.fullWeeks
      ? `${num1(a.perWeek)} sedute a settimana · obiettivo raggiunto in ${hit} delle ultime ${closed.length}`
      : 'Le medie partono dalla prima settimana completa.'));
}

// "Leg curl, Hip thrust (Biasca), +2": the gym only where the same name appears twice.
function liftNames(rows, max = 3) {
  const name = (r) => (rows.filter((x) => x.ex.name === r.ex.name).length > 1 ? `${r.ex.name} (${r.gymName})` : r.ex.name);
  return rows.slice(0, max).map(name).join(', ') + (rows.length > max ? ` +${rows.length - max}` : '');
}

function liftsCard(a) {
  const active = a.rows.filter((r) => r.trend !== 'pausa');
  if (!active.length) return null;
  const open = (f) => { exFilter = f; exGym = 'all'; exQuery = ''; openTab('esercizi'); };
  const of = (t) => active.filter((r) => r.trend === t);
  const parts = [['sale', 'crescono', 'cresce'], ['stabile', 'stabili', 'stabile'], ['fermo', 'fermi', 'fermo'], ['calo', 'in calo', 'in calo'], ['pochi', 'con pochi dati', 'con pochi dati']]
    .map(([k, many, one]) => ({ k, n: of(k).length, label: of(k).length === 1 ? one : many })).filter((p) => p.n);
  const line = (filter, tone, title, rows) => (rows.length ? h('button', { class: 'lift-line', onclick: () => open(filter) },
    h('span', { class: `lift-n ${tone}` }, rows.length),
    h('span', { class: 'grow' }, h('b', null, title), h('span', { class: 'small muted' }, liftNames(rows))), icon('next', 16)) : null);
  const still = of('fermo').sort((x, y) => y.sinceBest - x.sinceBest);
  return h('section', { class: 'card' },
    cardHead('Esercizi', `${active.length} attivi`),
    h('div', { class: 'stack-bar', 'aria-hidden': 'true' }, parts.map((p) => h('i', { class: p.k, style: `flex-grow:${p.n}` }))),
    h('ul', { class: 'legend' }, parts.map((p) => h('li', null, h('i', { class: p.k }), h('b', null, p.n), ` ${p.label}`))),
    line('calo', 'bad', 'In calo', of('calo')),
    line('fermo', 'warn', 'Fermi da almeno 3 sedute', still),
    line('max', 'good', 'Al massimo del range', active.filter((r) => r.atMax)));
}

const SIDE_MUSCLES = ['addome', 'lombari', 'adduttori', 'altro'];   // not worth a spot in the short list
const muscleRows = (a) => a.muscles.filter((m) => m.plan || m.direct)
  .map((m) => ({ ...m, share: m.plan ? m.direct / m.plan : 1 })).sort((x, y) => x.share - y.share || x.direct - y.direct);
const muscleRow = (m, detail = false) => h('li', null,
  h('div', { class: 'row between' }, h('b', null, m.label),
    h('span', { class: 'stat' }, h('b', null, num1(m.direct)), h('span', { class: 'muted' }, m.plan ? ` su ${num1(m.plan)}` : ' fuori scheda'))),
  h('div', { class: 'meter' }, h('i', { style: `width:${Math.min(100, m.share * 100).toFixed(1)}%` })),
  detail ? h('div', { class: 'small muted' }, `${num1(m.perWeek)} sedute a settimana${m.indirect ? ` · +${num1(m.indirect)} serie indirette` : ''}`) : null);

function musclesCard(a) {
  if (!a.fullWeeks) return null;
  const rows = muscleRows(a).filter((m) => !SIDE_MUSCLES.includes(m.key)).slice(0, 5);
  if (!rows.length) return null;
  return h('section', { class: 'card' }, cardHead('Muscoli più indietro', `media ${a.weeks} settimane`),
    h('p', { class: 'small muted' }, 'Serie a settimana rispetto a un giro completo delle tue schede.'),
    h('ul', { class: 'meters' }, rows.map((m) => muscleRow(m))),
    moreBtn('Tutti i muscoli', () => go('#/storico/muscoli')));
}

function durationCard(a) {
  if (!a.duration.length) return null;
  const max = D.goals().minutes;
  return h('section', { class: 'card' }, cardHead('Durata tipica', `limite ${max} min`),
    h('div', { class: 'tiles' }, a.duration.map((d) => { const m = Math.round(d.median); return h('div', { class: m > max ? 'over' : '' },
      h('b', null, m, h('small', null, ' min')), h('span', null, d.kind, m > max ? ` · +${m - max}` : '')); })),
    h('p', { class: 'small muted foot' }, 'Dall\'inizio all\'ultima serie registrata.'));
}

function viewMuscles() {
  const a = liveAnalysis(muscleWeeks);
  const head = [backBtn('Storico', '#/storico'), h('h1', null, 'Muscoli')];
  if (!a || !a.fullWeeks) return [...head, h('div', { class: 'empty-state' }, 'Le medie partono dalla prima settimana completa.')];
  return [...head,
    h('div', { style: 'margin-bottom:10px' }, seg([4, 8, 12].map((w) => ({ value: w, label: `${w} sett.` })), muscleWeeks, (v) => { muscleWeeks = v; render({ keepScroll: true }); })),
    h('p', { class: 'small muted' }, `Serie dirette a settimana, media di ${plural(a.weeks, 'settimana completa', 'settimane complete')} (${dm(a.from)} – ${dm(a.to)}), tutte le palestre.${a.weeks < muscleWeeks ? ' Lo storico non è più lungo.' : ''}`),
    h('ul', { class: 'card meters' }, muscleRows(a).map((m) => muscleRow(m, true))),
    h('p', { class: 'small muted' }, 'Barra piena: quanto prevede un giro completo delle schede, contato sulla seduta più completa tra le ultime 3 di ogni tipo. Le indirette (per esempio i tricipiti nella panca) valgono mezza serie.'),
    a.unknown.length ? h('p', { class: 'small muted' }, `Da classificare: ${a.unknown.join(', ')}. Scegli il gruppo in Impostazioni › Esercizi.`) : null];
}

// ------------------------------------------------------------ Sedute

const WEEKS_SHOWN = 8;

function sessionItem(r) {
  const s = r.session, d = new Date(s.startedAt);
  const mins = r.minutes == null ? null : `${Math.max(1, Math.round(r.minutes))} min`;
  return h('li', { class: 'tap', onclick: () => go(`#/storico/sessione/${s.id}`) },
    h('div', { class: 'datebox' }, h('b', null, d.getDate()), d.toLocaleDateString('it-CH', { weekday: 'short' })),
    h('div', { class: 'grow' },
      h('div', { class: 'ttl' }, s.templateName, s.finishedAt ? null : h('span', { class: 'pill up' }, 'in corso'), r.recs.size ? recPill(r.recs.size) : null),
      h('div', { class: 'small muted one-line' }, [mins, `${r.sets} serie`, gymName(s.gymId)].filter(Boolean).join(' · '))),
    h('div', { class: 'cmps' },
      h('div', null, [['up', r.up], ['same', r.same], ['down', r.down]].filter(([, n]) => n).map(([c, n]) => h('span', { class: 'cmp-n' }, n, cmpMark(c))))));
}

function viewSessions() {
  const rows = allRows();
  if (!rows.length) return noSessions();
  const goal = D.goals().week;
  const planned = [...new Set([...S.templates.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((t) => kindOf({ templateName: t.name })))];
  const kinds = [...planned, ...new Set(rows.map((r) => r.kind).filter((k) => !planned.includes(k)))].filter((k) => rows.some((r) => r.kind === k));
  if (!kinds.includes(sessKind)) sessKind = 'all';
  const out = [kinds.length > 1 ? chips([['all', 'Tutte'], ...kinds.map((k) => [k, k])], sessKind, (v) => { sessKind = v; weeksShown = WEEKS_SHOWN; render(); }) : null];

  let groups;
  if (sessKind === 'all') {
    groups = byWeek(rows, Date.now()).map((w) => {
      const missing = w.open ? [] : planned.filter((k) => kinds.includes(k) && !w.items.some((r) => r.kind === k));
      const end = new Date(w.end - DAY / 2);
      const days = new Date(w.start).getMonth() === end.getMonth() ? `${new Date(w.start).getDate()} – ${dm(end)}` : `${dm(w.start)} – ${dm(end)}`;
      return { title: w.open ? 'Questa settimana' : days, side: `${w.count} di ${goal}`, ok: w.count >= goal,
        note: missing.length && w.items.length ? `senza ${missing.join(' e ')}` : null, items: w.items };
    });
  } else {
    const byMonth = new Map();
    for (const r of rows.filter((x) => x.kind === sessKind)) {
      const k = new Date(r.session.startedAt).toLocaleDateString('it-CH', { month: 'long', year: 'numeric' });
      if (!byMonth.has(k)) byMonth.set(k, []);
      byMonth.get(k).push(r);
    }
    groups = [...byMonth].map(([title, items]) => ({ title, side: plural(items.length, 'seduta', 'sedute'), items }));
  }
  for (const g of groups.slice(0, weeksShown)) {
    out.push(h('div', { class: 'grp' }, h('b', null, g.title), g.note ? h('span', null, g.note) : null, h('span', { class: `side ${g.ok ? 'ok' : ''}` }, g.side)),
      g.items.length ? h('ul', { class: 'list' }, g.items.map(sessionItem)) : h('p', { class: 'small muted none' }, g.title === 'Questa settimana' ? 'Ancora nessuna seduta.' : 'Nessuna seduta.'));
  }
  if (groups.length > weeksShown) out.push(h('button', { class: 'btn ghost block', style: 'margin-top:14px', onclick: () => { weeksShown += WEEKS_SHOWN; render({ keepScroll: true }); } }, 'Mostra altre'));
  out.push(h('p', { class: 'small muted foot' }, '↑ meglio, = uguale, ↓ peggio: prima serie di ogni esercizio rispetto alla volta prima. Coppa: peso mai sollevato prima restando nel range.'));
  return out;
}

const chips = (options, value, onChange) => h('div', { class: 'chips' }, options.map(([v, l]) =>
  h('button', { class: v === value ? 'on' : '', 'aria-pressed': String(v === value), onclick: () => onChange(v) }, l)));

// ------------------------------------------------------------ Esercizi

function viewExercises() {
  const a = liveAnalysis();
  const gyms = D.gyms();
  if (exGym !== 'all' && !S.gyms.has(exGym)) exGym = 'all';
  const list = h('div');
  const draw = () => {
    const q = exQuery.trim().toLowerCase();
    const inScope = (e) => (exGym === 'all' || e.gymId === exGym) && (!q || e.name.toLowerCase().includes(q));
    const rows = (a?.rows ?? []).filter((r) => inScope(r.ex));
    const byId = new Map(rows.map((r) => [r.ex.id, r]));
    const others = [...S.exercises.values()].filter((e) => inScope(e) && !byId.has(e.id)).sort(byName);
    const item = (e) => {
      const r = byId.get(e.id);
      return h('li', { class: 'tap', onclick: () => go(`#/storico/esercizio/${e.id}`) },
        h('div', { class: 'grow' }, h('div', { class: 'ttl' }, e.name),
          h('div', { class: 'small muted' }, [r ? `${fmtSet(r.top)} · ${dm(r.lastAt)}` : null, exGym === 'all' && gyms.length > 1 ? gymName(e.gymId) : null].filter(Boolean).join(' · '))),
        r && r.trend !== 'pausa' ? h('div', { class: 'ex-side' }, h('div', null, r.atMax ? h('span', { class: 'ov-tag good' }, 'Max range') : null, trendTag(r.trend)), spark(r.points)) : null);
    };
    const fold = (title, exs) => (exs.length ? h('details', { class: 'fold', open: !!q }, h('summary', null, title, h('span', { class: 'muted' }, exs.length), icon('chevron', 18)),
      h('ul', { class: 'list' }, exs.map(item))) : null);
    const active = rows.filter((r) => r.trend !== 'pausa' && (exFilter === 'all' || (exFilter === 'max' ? r.atMax : r.trend === exFilter))).map((r) => r.ex).sort(byName);
    const groups = byMuscle(active).map(([k, exs]) => [h('h3', null, MUSCLE_LABEL[k]), h('ul', { class: 'list' }, exs.map(item))]);
    const folds = exFilter === 'all' ? [
      fold('In pausa', rows.filter((r) => r.trend === 'pausa').map((r) => r.ex).sort(byName)),
      fold('Mai fatti', others.filter((e) => !e.archived)), fold('Archiviati', others.filter((e) => e.archived))] : [];
    const empty = !active.length && !folds.some(Boolean);
    list.replaceChildren(...[groups, empty ? h('div', { class: 'empty-state' }, 'Nessun esercizio con questi filtri.') : null, folds].flat(Infinity).filter(Boolean));
  };
  draw();
  return [
    h('div', { class: 'search' }, icon('search', 18), h('input', { class: 'input', type: 'search', placeholder: 'Cerca un esercizio', 'aria-label': 'Cerca un esercizio', value: exQuery, oninput: (e) => { exQuery = e.target.value; draw(); } })),
    gyms.length > 1 ? h('div', { style: 'margin:10px 0' }, seg([{ value: 'all', label: 'Tutte' }, ...gyms.map((g) => ({ value: g.id, label: g.name }))], exGym, (v) => { exGym = v; render({ keepScroll: true }); })) : null,
    chips([['all', 'Tutti'], ['sale', 'Crescono'], ['max', 'Max range'], ['stabile', 'Stabili'], ['fermo', 'Fermi'], ['calo', 'In calo']], exFilter, (v) => { exFilter = v; render({ keepScroll: true }); }),
    list,
  ];
}

// ------------------------------------------------------------ Session detail

const backBtn = (label, hash) => h('button', { class: 'back-btn', onclick: () => (navStack.length > 1 ? history.back() : go(hash)) }, icon('back', 20), label);
const setsLine = (sets) => workSets(sets).map((s) => `${s.reps} × ${fmtW(s.weight)}`).join('  ·  ');

// One closed line per block of sets; a tap opens the rows, where each set can be edited.
function setsFold(key, ex, sets, summary) {
  const roles = rolesOf(ex, sets);
  const notes = sets.filter((s) => s.note).map((s) => s.note);
  return h('details', { class: 'sets-fold', open: openFolds.has(key), ontoggle: (e) => { if (e.target.open) openFolds.add(key); else openFolds.delete(key); } },
    h('summary', null, h('div', { class: 'grow' }, summary, h('div', { class: 'line' }, setsLine(sets) || 'solo avvicinamento'),
      notes.length ? h('div', { class: 'notes' }, notes.join(' · ')) : null), icon('chevron', 18)),
    h('ul', { class: 'sets' }, sets.map((s, i) => setRow(s, i, { onTap: () => editSet(s), role: roles[i] }))));
}

function viewSessionDetail(id) {
  const sess = S.sessions.get(id);
  if (!sess) return [backBtn('Storico', '#/storico'), h('div', { class: 'empty-state' }, 'Sessione non trovata.')];
  const r = allRows().find((x) => x.session.id === id);
  const sets = D.setsOf(id);
  const order = [...new Set([...sess.items.map((i) => i.exerciseId), ...sets.map((s) => s.exerciseId)])]
    .filter((exId) => sets.some((s) => s.exerciseId === exId));
  const mins = r.minutes == null ? '–' : Math.max(1, Math.round(r.minutes));
  return [
    h('div', { class: 'row between' }, backBtn('Storico', '#/storico'),
      h('button', { class: 'icon-btn plain', 'aria-label': 'Altre azioni', onclick: () => sessionMenu(sess, sets) }, icon('more'))),
    h('h1', null, sess.templateName),
    h('p', { class: 'muted sub' }, `${fmtDateLong(sess.startedAt)} · ${gymName(sess.gymId)}`),
    !sess.finishedAt ? h('button', { class: 'btn primary block', onclick: () => go('#/sessione') }, 'Riprendi sessione') : null,
    h('div', { class: 'stats' },
      h('div', { class: 'card' }, h('b', null, mins), h('span', null, 'minuti')),
      h('div', { class: 'card' }, h('b', null, r.sets), h('span', null, 'serie di lavoro')),
      h('div', { class: 'card' }, h('b', null, r.recs.size), h('span', null, 'record'))),
    sess.note ? h('p', { class: 'small muted' }, sess.note) : null,
    h('div', { class: 'list folds' }, order.map((exId) => {
      const ex = S.exercises.get(exId), row = r.rows.find((x) => x.exId === exId);
      return setsFold(`${id}|${exId}`, ex, sets.filter((s) => s.exerciseId === exId), [
        h('div', { class: 'ttl' }, row ? cmpMark(row.cmp) : null, exName(exId), r.recs.has(exId) ? recPill('record') : null),
        row?.prev ? h('div', { class: 'small muted' }, `${row.cmp === 'reset' ? 'Peso scalato: ' : ''}prima ${fmtSet(row.prev)}`) : null]);
    })),
    h('p', { class: 'small muted foot' }, 'Tocca un esercizio per vedere e modificare le serie. Il confronto è sulla prima serie di lavoro.'),
  ];
}

function sessionMenu(sess, sets) {
  sheet((close) => [
    h('h2', null, `${sess.templateName} · ${fmtDate(sess.startedAt)}`),
    h('div', { class: 'stack' },
      h('button', { class: 'btn danger block', onclick: async () => {
        if (!confirm(`Eliminare questa sessione e le sue ${sets.length} serie? Non si può annullare.`)) return;
        const ops = sets.map((s) => ({ store: 'sets', del: s.id }));
        ops.push({ store: 'sessions', del: sess.id });
        if (S.meta.activeSessionId === sess.id) ops.push({ store: 'meta', del: 'activeSessionId' });
        await D.write(ops);
        close(); go('#/storico');
      } }, 'Elimina sessione'),
      h('button', { class: 'btn block', onclick: close }, 'Annulla')),
  ]);
}

// ------------------------------------------------------------ Exercise detail

function viewExercise(id) {
  const ex = S.exercises.get(id);
  if (!ex) return [backBtn('Storico', '#/storico'), h('div', { class: 'empty-state' }, 'Esercizio non trovato.')];
  const hist = D.historyOf(id);
  const rows = allRows();
  const t = liveAnalysis()?.rows.find((r) => r.ex.id === id);
  const why = !t ? null : t.trend === 'fermo' ? `nessun miglioramento da ${t.sinceBest} sedute`
    : t.trend === 'pausa' ? `ultima volta ${agoText(t.lastAt)}` : t.trend === 'pochi' ? 'servono almeno 3 sedute'
    : t.trend === 'calo' ? 'ultime due sedute sotto le precedenti' : null;
  const shown = showAllHist === id ? hist : hist.slice(0, 8);
  return [
    h('div', { class: 'row between' }, backBtn('Indietro', '#/storico'),
      h('button', { class: 'btn small', onclick: () => editExercise(ex, { showArchive: true }) }, 'Modifica')),
    h('h1', null, ex.name),
    h('p', { class: 'muted small sub' }, `${gymName(ex.gymId)} · ${schemeLabel(ex)}${ex.archived ? ' · archiviato' : ''}`),
    t ? h('p', { class: 'tags small muted' }, trendTag(t.trend), t.atMax ? h('span', { class: 'ov-tag good' }, 'Max range') : null, why) : null,
    ex.setupNote ? h('div', { class: 'note-chip setup' }, '⚙︎ ', ex.setupNote) : null,
    ex.nextNote ? h('div', { class: 'note-chip next' }, '→ ', ex.nextNote) : null,
    hist.length ? exerciseProgress(hist, ex, rows) : h('div', { class: 'empty-state' }, 'Ancora nessuna serie registrata.'),
    hist.length ? nextTimeCard(ex, hist[0], hist[1]) : null,
    hist.length ? h('h2', null, 'Sedute') : null,
    hist.length ? h('div', { class: 'list folds' }, shown.map(({ session, sets }) => {
      const r = rows.find((x) => x.session.id === session.id), row = r?.rows.find((x) => x.exId === id);
      return setsFold(`ex|${session.id}|${id}`, ex, sets, h('div', { class: 'ttl' }, row ? cmpMark(row.cmp) : null, fmtDate(session.startedAt), r?.recs.has(id) ? recPill('record') : null));
    })) : null,
    shown.length < hist.length ? h('button', { class: 'btn ghost block', style: 'margin-top:12px', onclick: () => { showAllHist = id; render({ keepScroll: true }); } }, `Mostra tutte (${hist.length})`) : null,
  ];
}

function schemeLabel(ex) {
  const inc = fmtW(ex.increment ?? DEFAULT_EX.increment);
  if (isTB(ex)) {
    const bo = backoffOf(ex);
    return `Top ${ex.repMin ?? '?'}–${ex.repMax ?? '?'} · B-off ${bo.repMin}–${bo.repMax} −${fmtW(bo.pct)}% · +${inc} kg`;
  }
  return `${ex.repMin ?? '?'}–${ex.repMax ?? '?'} rip · +${inc} kg`;
}


function nextTimeCard(ex, last, prev) {
  const sugg = suggestFor(ex, last.sets, [], prev?.sets);
  const work = (sugg || []).filter((x) => x.kind === 'work');
  if (!work.length) return null;
  return [
    h('h2', null, 'Prossima volta'),
    progressCard(ex, sugg),
    h('div', { class: 'card', style: 'padding:6px 4px;margin-top:8px' }, h('ul', { class: 'sets' },
      planRows(ex, sugg, last.sets))),
    h('p', { class: 'small muted', style: 'margin:6px 2px 0' }, `Basato su ${fmtDate(last.session.startedAt)}. Range e incremento si cambiano con «Modifica».`),
  ];
}

// ============================================================ Progress charts

const e1rm = (set) => (set.weight || 0) * (1 + set.reps / 30);   // Epley
const heaviest = (sets) => [...sets].sort((a, b) => b.weight - a.weight || b.reps - a.reps)[0];
const bestE1rmSet = (ex, work) => (isTB(ex) ? work[0] : [...work].sort((a, c) => e1rm(c) - e1rm(a))[0]);

// The views of the chart. All of them compare the exercise with itself, in the same gym.
const METRICS = {
  e1rm: {
    label: '1RM', decimals: 1,
    help: (ex) => `1RM stimato (Epley): peso × (1 + ripetizioni / 30), sulla ${isTB(ex) ? 'top set' : 'serie migliore'}. ${(ex.repMax ?? 0) > 10
      ? 'Oltre le 10 ripetizioni la stima è poco precisa: guarda la direzione, non il numero.' : 'Può scendere quando sali di peso e fai meno ripetizioni.'}`,
    point: (work, ex) => { const b = bestE1rmSet(ex, work); return { y: e1rm(b), detail: `dalla serie ${fmtSet(b)}` }; },
  },
  reps: {
    label: 'Ripetizioni',
    help: () => 'Prima serie di lavoro. Fascia: il tuo range. In alto il peso in kg: quando sali, le ripetizioni ripartono.',
  },
  top: {
    label: 'Serie top', decimals: 1,
    help: (ex) => (isTB(ex) ? 'Il peso della top set (prima serie di lavoro).' : 'Il peso più alto usato in una serie di lavoro.'),
    point: (work, ex) => { const b = isTB(ex) ? work[0] : heaviest(work); return { y: b.weight || 0, detail: fmtSet(b) }; },
  },
  volume: {
    label: 'Volume', decimals: 0,
    help: () => 'Somma di peso × ripetizioni delle serie di lavoro, avvicinamento escluso.',
    point: (work) => ({ y: volume(work), detail: `${work.length} serie di lavoro` }),
  },
};
const RANGES = { '3m': 91, '6m': 182, '1a': 365, all: Infinity };
const REPS_SHOWN = 24;   // more columns than this do not fit on a phone

function exerciseProgress(hist, ex, rows) {
  const recs = new Map(rows.map((r) => [r.session.id, r.recs]));
  const isRec = (r) => !!recs.get(r.session.id)?.has(ex.id);
  const all = hist.slice().reverse().map(({ session, sets }) => ({ session, work: workSets(sets) })).filter((r) => r.work.length);
  if (!all.length) return null;
  const inRange = all.flatMap((r) => r.work).filter((s) => s.reps >= (ex.repMin ?? 1));
  const best = heaviest(inRange.length ? inRange : all.flatMap((r) => r.work));
  const box = h('div');
  const draw = () => {
    const m = METRICS[chartMetric], reps = chartMetric === 'reps';
    const period = all.filter((r) => r.session.startedAt >= Date.now() - RANGES[chartRange] * DAY);
    const shown = reps ? period.slice(-REPS_SHOWN) : period;
    const points = shown.map((r) => ({ x: r.session.startedAt, pr: isRec(r), badge: isRec(r) ? 'Record di peso' : null,
      ...(reps ? { reps: r.work[0].reps, weight: r.work[0].weight ?? 0 } : m.point(r.work, ex)) }));
    let trend = null;
    if (!reps && points.length >= 2) {
      const diff = points.at(-1).y - points[0].y, sign = diff > 0 ? '+' : diff < 0 ? '−' : '±';
      const pct = points[0].y ? ` (${sign}${Math.abs(Math.round((diff / points[0].y) * 100))}%)` : '';
      trend = `${sign}${(Math.round(Math.abs(diff) * 10 ** m.decimals) / 10 ** m.decimals).toLocaleString('it-CH')} kg${pct} dal ${dm(points[0].x)}`;
    }
    box.replaceChildren(...[
      h('div', { class: 'card chart-card' },
        seg(Object.entries(METRICS).map(([value, x]) => ({ value, label: x.label })), chartMetric, (v) => { chartMetric = v; draw(); }, 'views'),
        h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:8px' },
          seg([{ value: '3m', label: '3M' }, { value: '6m', label: '6M' }, { value: '1a', label: '1A' }, { value: 'all', label: 'Tutto' }], chartRange, (v) => { chartRange = v; draw(); }, 'mini')),
        reps && points.length ? repsChart(points, { min: ex.repMin, max: ex.repMax }) : lineChart(points, { decimals: m.decimals }),
        trend ? h('p', { class: 'trend' }, trend) : null,
        h('p', { class: 'small muted foot' }, m.help(ex), shown.length < period.length ? ` Ultime ${REPS_SHOWN} sedute.` : ''),
        points.some((p) => p.pr) ? h('p', { class: 'small muted chart-legend' }, h('span', { class: 'legend-dot pr' }), h('span', null, 'Record di peso')) : null),
      h('div', { class: 'stats two' },
        h('div', { class: 'card' }, h('b', null, fmtSet(best)), h('span', null, inRange.length ? 'più pesante nel range' : 'serie più pesante')),
        h('div', { class: 'card' }, h('b', null, all.length), h('span', null, all.length === 1 ? 'seduta' : 'sedute')))].filter(Boolean));
  };
  draw();
  return box;
}

// ============================================================ Settings

// One line of a settings group: icon, title, value or short explanation, arrow.
const setItem = (ic, title, { sub = null, value = null, onclick = null, tone = '' } = {}) => h('li', { class: onclick ? 'tap' : '', onclick },
  h('span', { class: `set-ic ${tone}` }, icon(ic, 19)),
  h('div', { class: 'grow' }, h('div', { class: 'ttl' }, title), sub ? h('div', { class: 'small muted' }, sub) : null),
  value != null ? h('span', { class: 'set-val' }, value) : null,
  onclick ? h('span', { class: 'set-next' }, icon('next', 16)) : null);

// Small form with one text field, instead of the browser's prompt.
function askName(title, value, onSave) {
  sheet((close) => {
    const input = h('input', { class: 'input', value, 'aria-label': title });
    const save = async () => { const v = input.value.trim(); if (!v) return toast('Il nome non può essere vuoto'); close(); await onSave(v); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    setTimeout(() => input.focus(), 50);
    return [h('h2', null, title), input, h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: close }, 'Annulla'), h('button', { class: 'btn primary', onclick: save }, 'Salva'))];
  });
}

function editGoals() {
  const g = D.goals();
  sheet((close) => {
    const line = (label, key, step, lo, hi, unit) => {
      const out = h('b', null, g[key]);
      const move = (d) => { g[key] = Math.min(hi, Math.max(lo, g[key] + d)); out.textContent = g[key]; };
      return h('div', { class: 'goal' }, h('span', { class: 'grow' }, label), h('button', { class: 'icon-btn', 'aria-label': `${label}: meno`, onclick: () => move(-step) }, '−'),
        h('span', { class: 'goal-v', 'aria-live': 'polite' }, out, h('small', null, unit)), h('button', { class: 'icon-btn', 'aria-label': `${label}: più`, onclick: () => move(step) }, '+'));
    };
    return [h('h2', null, 'Obiettivi'), line('Sedute a settimana', 'week', 1, 1, 7, 'sedute'), line('Durata massima', 'minutes', 5, 20, 240, 'minuti'),
      h('p', { class: 'small muted' }, 'Servono solo allo Storico, per dirti se sei in linea. Non cambiano le schede e restano nel backup.'),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: close }, 'Annulla'),
        h('button', { class: 'btn primary', onclick: async () => { await D.setGoals(g); close(); render({ keepScroll: true }); } }, 'Salva'))];
  });
}

const backupOld = () => S.sessions.size > 0 && daysSince(S.meta.lastBackupAt) >= BACKUP_WARN_DAYS;

function viewSettings() {
  if (D.isEmpty()) return viewWelcome();
  const last = S.meta.lastBackupAt, g = D.goals(), gyms = D.gyms();
  const tone = !last ? 'bad' : backupOld() ? 'warn' : 'good';
  const exs = [...S.exercises.values()].filter((e) => !e.archived).length;
  return [
    h('h1', null, 'Impostazioni'),
    h('div', { class: 'card backup' },
      h('div', { class: 'row' }, h('span', { class: `set-ic ${tone}` }, icon(tone === 'good' ? 'check' : 'shield', 19)),
        h('div', { class: 'grow' }, h('div', { class: 'ttl' }, !last ? 'Nessun backup' : tone === 'warn' ? 'Backup da rifare' : 'Backup a posto'),
          h('div', { class: 'small muted' }, last ? `Ultimo: ${fmtDate(last)} (${relDays(last)})` : 'I dati sono solo su questo telefono.'))),
      h('button', { class: 'btn primary block', onclick: doBackup }, 'Backup ora')),

    h('h3', null, 'Allenamento'),
    h('ul', { class: 'list set-list' },
      setItem('target', 'Obiettivi', { sub: `${plural(g.week, 'seduta', 'sedute')} a settimana, max ${g.minutes} min`, onclick: editGoals }),
      setItem('sheet', 'Schede', { value: S.templates.size, onclick: () => go('#/impostazioni/schede') }),
      setItem('allena', 'Esercizi', { value: exs, onclick: () => go('#/impostazioni/esercizi') }),
      setItem('pin', 'Palestre', { value: gyms.length, onclick: () => go('#/impostazioni/palestre') })),

    h('h3', null, 'Dati'),
    h('ul', { class: 'list set-list' },
      setItem('load', 'Importa o ripristina', { sub: 'Da un file di backup o del coach', onclick: pickImportFile }),
      setItem('table', 'Esporta in CSV', { sub: 'Tutte le serie, per un foglio di calcolo', onclick: exportCsv }),
      setItem('shield', persisted === true ? 'Memoria protetta' : 'Memoria non protetta', { tone: persisted === true ? '' : 'warn',
        sub: persisted === true ? 'Il telefono non cancella i dati da solo. Il backup serve comunque.' : 'Il telefono potrebbe liberare spazio cancellando i dati: fai spesso il backup.' })),

    h('p', { class: 'small muted version' }, `Gym Log ${APP_VERSION} · ${S.sessions.size} sedute, ${S.sets.size} serie`),
  ];
}

const settingsHead = (title) => [backBtn('Impostazioni', '#/impostazioni'), h('h1', null, title)];

function viewTemplates() {
  return [...settingsHead('Schede'), D.gyms().map((g) => [
    h('h3', null, g.name),
    h('ul', { class: 'list' }, D.templatesOf(g.id).map((t) => h('li', { class: 'tap', onclick: () => go(`#/impostazioni/scheda/${t.id}`) },
      h('div', { class: 'grow' }, h('div', { class: 'ttl' }, t.name), h('div', { class: 'small muted' }, plural(t.items.length, 'esercizio', 'esercizi'))), h('span', { class: 'set-next' }, icon('next', 16)))),
    h('li', { class: 'tap add', onclick: () => askName(`Nuova scheda · ${g.name}`, '', async (name) => {
      const t = { id: uid(), gymId: g.id, name, order: D.templatesOf(g.id).length, items: [] };
      await D.put('templates', t);
      go(`#/impostazioni/scheda/${t.id}`);
    }) }, '+ Nuova scheda')),
  ])];
}

function viewGyms() {
  const current = currentGymId();
  return [...settingsHead('Palestre'),
    h('p', { class: 'small muted' }, 'Tocca una palestra per cambiarle nome. Schede ed esercizi restano separati.'),
    h('ul', { class: 'list' }, D.gyms().map((g) => h('li', { class: 'tap', onclick: () => askName('Nome della palestra', g.name, async (name) => { await D.put('gyms', { ...g, name }); render({ keepScroll: true }); }) },
      h('div', { class: 'grow' }, h('div', { class: 'ttl' }, g.name, g.id === current ? h('span', { class: 'pill' }, 'attuale') : null),
        h('div', { class: 'small muted' }, `${plural(D.templatesOf(g.id).length, 'scheda', 'schede')} · ${plural(D.exercisesOf(g.id).length, 'esercizio', 'esercizi')}`)), h('span', { class: 'set-next' }, icon('next', 16)))),
    h('li', { class: 'tap add', onclick: () => askName('Nuova palestra', '', async (name) => { await D.put('gyms', { id: uid(), name, order: D.gyms().length }); render({ keepScroll: true }); }) }, '+ Aggiungi palestra'))];
}

function viewExerciseSettings() {
  const gyms = D.gyms();
  if (!S.gyms.has(setGym)) setGym = currentGymId();
  const list = h('div');
  const row = (e) => h('li', { class: 'tap', onclick: () => editExercise(e, { showArchive: true }) },
    h('div', { class: 'grow' }, h('div', { class: 'ttl' }, e.name), h('div', { class: 'small muted' }, schemeLabel(e))), h('span', { class: 'set-next' }, icon('next', 16)));
  const draw = () => {
    const q = setQuery.trim().toLowerCase();
    const of = (archived) => D.exercisesOf(setGym, { archived }).filter((e) => !q || e.name.toLowerCase().includes(q));
    const arch = of(true), groups = byMuscle(of(false)).map(([k, exs]) => [h('h3', null, MUSCLE_LABEL[k]), h('ul', { class: 'list' }, exs.map(row))]).flat();
    list.replaceChildren(...[...groups, arch.length ? h('details', { class: 'fold', open: !!q }, h('summary', null, 'Archiviati', h('span', { class: 'muted' }, arch.length), icon('chevron', 18)), h('ul', { class: 'list' }, arch.map(row))) : null,
      !groups.length && !arch.length ? h('div', { class: 'empty-state' }, 'Nessun esercizio trovato.') : null].filter(Boolean));
  };
  draw();
  return [...settingsHead('Esercizi'),
    h('div', { class: 'search' }, icon('search', 18), h('input', { class: 'input', type: 'search', placeholder: 'Cerca un esercizio', 'aria-label': 'Cerca un esercizio', value: setQuery, oninput: (e) => { setQuery = e.target.value; draw(); } })),
    gyms.length > 1 ? h('div', { style: 'margin:10px 0' }, seg(gyms.map((g) => ({ value: g.id, label: g.name })), setGym, (v) => { setGym = v; render({ keepScroll: true }); })) : null,
    h('button', { class: 'btn ghost block', onclick: () => pickExercise(setGym, { title: 'Nuovo esercizio' }, (id) => { render({ keepScroll: true }); editExercise(S.exercises.get(id), { showArchive: true }); }) }, '+ Nuovo esercizio'),
    list];
}

function viewTemplateEdit(id) {
  const t = S.templates.get(id);
  if (!t) return h('div', { class: 'empty-state' }, 'Scheda non trovata.');
  const save = async (patch) => { await D.put('templates', { ...S.templates.get(id), ...patch }); render({ keepScroll: true }); };
  const items = t.items;
  const move = (i, d) => {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j], next[i]];
    save({ items: next });
  };
  return [
    backBtn('Schede', '#/impostazioni/schede'),
    h('div', { class: 'row between' }, h('h1', { class: 'grow' }, t.name),
      h('button', { class: 'btn small', onclick: () => {
        askName('Nome della scheda', t.name, (name) => save({ name }));
      } }, 'Rinomina')),
    h('p', { class: 'small muted' }, `${S.gyms.get(t.gymId)?.name ?? ''} · tocca «facoltativo» per cambiarlo. Le modifiche non toccano lo storico.`),
    items.length ? h('ul', { class: 'list' }, items.map((it, i) => h('li', null,
      h('div', { class: 'grow' },
        h('div', { style: 'font-weight:600' }, exName(it.exerciseId)),
        h('button', { class: 'link-btn', onclick: () => {
          save({ items: items.map((x, k) => (k === i ? { ...x, optional: !x.optional } : x)) });
        } }, it.optional ? h('span', { class: 'pill opt' }, 'facoltativo') : 'obbligatorio')),
      h('button', { class: 'icon-btn', disabled: i === 0, 'aria-label': 'Su', onclick: () => move(i, -1) }, '↑'),
      h('button', { class: 'icon-btn', disabled: i === items.length - 1, 'aria-label': 'Giù', onclick: () => move(i, 1) }, '↓'),
      h('button', { class: 'icon-btn', 'aria-label': 'Togli dalla scheda', onclick: () => {
        if (confirm(`Togliere ${exName(it.exerciseId)} dalla scheda? Lo storico resta.`)) save({ items: items.filter((_, k) => k !== i) });
      } }, '✕'))))
      : h('div', { class: 'empty-state' }, 'Scheda vuota.'),
    h('button', { class: 'btn block', style: 'margin-top:12px', onclick: () => pickExercise(t.gymId, { exclude: items.map((i) => i.exerciseId), title: `Aggiungi a ${t.name}` },
      (exId) => save({ items: [...S.templates.get(id).items, { exerciseId: exId, optional: false }] })) }, '+ Aggiungi esercizio'),
    h('button', { class: 'btn danger block', style: 'margin-top:24px', onclick: async () => {
      if (!confirm(`Eliminare la scheda «${t.name}»? Sessioni ed esercizi restano nello storico.`)) return;
      await D.del('templates', id);
      go('#/impostazioni/schede');
    } }, 'Elimina scheda'),
  ];
}

// ============================================================ Backup / import / export

// Builds the file synchronously so the share sheet keeps the user's tap gesture (needed on iOS).
function doBackup() {
  const json = JSON.stringify(D.exportObject());
  const name = `gymlog-backup-${stamp()}.json`;
  const file = new File([json], name, { type: 'application/json' });
  const mark = async () => { await D.setMeta('lastBackupAt', Date.now()); toast('Backup completato'); render({ keepScroll: true }); };
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: 'Backup Gym Log' })
      .then(mark)
      .catch((e) => { if (e.name !== 'AbortError') { downloadBlob(file, name); mark(); } });
  } else {
    downloadBlob(file, name);
    mark();
  }
}

function exportCsv() {
  const name = `gymlog-serie-${stamp()}.csv`;
  const file = new File(['﻿' + D.toCsv()], name, { type: 'text/csv' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: 'Serie Gym Log' }).catch(() => {});
  } else downloadBlob(file, name);
}

function pickImportFile() {
  const input = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none' });
  input.addEventListener('change', async () => {
    const f = input.files[0];
    input.remove();
    if (!f) return;
    let obj;
    try { obj = D.validateBackup(JSON.parse(await f.text())); } catch (e) {
      return toast(e instanceof SyntaxError ? 'File non leggibile (JSON non valido).' : e.message, null, 5000);
    }
    confirmImport(obj);
  });
  document.body.append(input);
  input.click();
}

function confirmImport(obj) {
  const d = obj.data;
  const empty = D.isEmpty();
  const run = async (mode) => {
    await D.importBackup(obj, mode);
    if (!S.meta.currentGymId || !S.gyms.has(S.meta.currentGymId)) await D.setMeta('currentGymId', D.gyms()[0]?.id ?? null);
    toast('Dati importati');
    go('#/');
  };
  sheet((close) => [
    h('h2', null, 'Importa backup'),
    h('p', { class: 'muted' }, `Creato il ${obj.exportedAt ? fmtDateLong(Date.parse(obj.exportedAt)) : '?'}.`),
    h('ul', { class: 'list' },
      h('li', null, h('span', { class: 'grow' }, 'Palestre'), h('b', null, d.gyms.map((g) => g.name).join(', ') || '–')),
      h('li', null, h('span', { class: 'grow' }, 'Schede'), h('b', null, d.templates.length)),
      h('li', null, h('span', { class: 'grow' }, 'Esercizi'), h('b', null, d.exercises.length)),
      h('li', null, h('span', { class: 'grow' }, 'Sessioni'), h('b', null, d.sessions.length)),
      h('li', null, h('span', { class: 'grow' }, 'Serie'), h('b', null, d.sets.length))),
    empty ? h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: close }, 'Annulla'),
      h('button', { class: 'btn primary', onclick: () => { close(); run('replace'); } }, 'Importa'))
      : [
        h('p', { class: 'small muted' }, '«Unisci» aggiunge i dati del file a quelli attuali (a parità di elemento vince il file). «Sostituisci» cancella tutto e ripristina il file.'),
        h('div', { class: 'stack' },
          h('button', { class: 'btn primary block', onclick: () => { close(); run('merge'); } }, 'Unisci con i dati attuali'),
          h('button', { class: 'btn danger block', onclick: () => {
            if (!confirm('Sostituire TUTTI i dati attuali con il contenuto del file? Fai prima un backup se non sei sicuro.')) return;
            close(); run('replace');
          } }, 'Sostituisci tutto'),
          h('button', { class: 'btn block', onclick: close }, 'Annulla')),
      ],
  ]);
}

// ============================================================ Start-up

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const watch = (w) => w && w.addEventListener('statechange', () => {
      if (w.state === 'installed' && navigator.serviceWorker.controller) {
        toast('Nuova versione disponibile', { label: 'Aggiorna', fn: () => w.postMessage('skipWaiting') }, 0);
      }
    });
    if (reg.waiting && navigator.serviceWorker.controller) {
      toast('Nuova versione disponibile', { label: 'Aggiorna', fn: () => reg.waiting.postMessage('skipWaiting') }, 0);
    }
    reg.addEventListener('updatefound', () => watch(reg.installing));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
  // Reload only when an update replaces a previous worker: on the very first install the
  // worker takes control via clients.claim(), and reloading then would interrupt the user.
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !hadController) return;
    reloading = true;
    location.reload();
  });
}

async function init() {
  try {
    await D.load();
  } catch (e) {
    app.replaceChildren(h('div', { class: 'empty-state' }, 'Impossibile aprire il database: ', e.message));
    return;
  }
  try {
    if (navigator.storage?.persist) persisted = (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch { persisted = null; }
  history.scrollRestoration = 'manual';   // handled by navigate()
  window.addEventListener('hashchange', navigate);
  if (S.meta.activeSessionId && !S.sessions.has(S.meta.activeSessionId)) await D.write([{ store: 'meta', del: 'activeSessionId' }]);
  // Computer and iPad open on the overview; the phone, or a running session, on the log as always.
  if (/^(#\/?)?$/.test(location.hash) && isWide() && !activeSession()) history.replaceState(null, '', '#/panoramica');
  initOverview(overviewUi);
  render();
  askForgotten();
  registerServiceWorker();
}

for (const a of document.querySelectorAll('#tabbar a')) {
  a.append(h('span', { class: 'tab-ic' }, icon(a.dataset.tab === 'home' ? 'allena' : a.dataset.tab, 26)), h('span', { class: 'tab-lbl', 'aria-hidden': 'true' }, a.getAttribute('aria-label')));
  a.addEventListener('click', (e) => { if (a.getAttribute('href') === location.hash) { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); } });
}

init();
