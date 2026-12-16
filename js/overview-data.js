// Analysis behind the Panoramica screen: pure functions over a backup snapshot, no DOM, no storage.
// Exercises are never merged across gyms: the same name in two gyms is two separate lifts.

export const MAX_MINUTES = 80;          // session length limit
const BROKEN_MINUTES = 240;             // longer than this = the session was never closed
const PAUSED_DAYS = 35;                 // exercise not done for this long = paused, not stalled
const STALL = 3;                        // exposures without a new best
const DAY = 86400000;

// Fine muscle groups: [key, label, group used by the rest of the app]
export const FINE = [
  ['petto', 'Petto', 'petto'], ['dorsali', 'Dorsali', 'schiena'], ['lombari', 'Lombari', 'schiena'],
  ['dant', 'Deltoidi anteriori', 'spalle'], ['dlat', 'Deltoidi laterali', 'spalle'], ['dpost', 'Deltoidi posteriori', 'spalle'],
  ['bicipiti', 'Bicipiti', 'bicipiti'], ['tricipiti', 'Tricipiti', 'tricipiti'],
  ['quadricipiti', 'Quadricipiti', 'gambe'], ['femorali', 'Femorali', 'gambe'], ['glutei', 'Glutei', 'glutei'],
  ['adduttori', 'Adduttori', 'gambe'], ['polpacci', 'Polpacci', 'gambe'], ['addome', 'Addome', 'addome'],
  ['altro', 'Da classificare', 'altro'],
];
const PARENT = Object.fromEntries(FINE.map(([k, , p]) => [k, p]));

// First match wins: [name pattern, direct muscle, muscles trained indirectly]
const RULES = [
  [/addom|abdom|crunch|plank|leg raise|sit.?up/, 'addome', []],
  [/leg press|squat|pressa|hack|affond|lunge/, 'quadricipiti', ['glutei']],
  [/leg ext|quadric/, 'quadricipiti', []],
  [/leg curl|femoral/, 'femorali', []],
  [/stacc|rumen|\brdl\b|deadlift/, 'femorali', ['glutei']],
  [/hip thrust|glute/, 'glutei', []],
  [/abduct|abdutt/, 'glutei', []],
  [/adduct|addutt/, 'adduttori', []],
  [/polpacc|calf/, 'polpacci', []],
  [/hyperext|iperest|lombar/, 'lombari', ['glutei']],
  [/tricip|push.?down|corda sopra|french|skull|\bdips?\b/, 'tricipiti', []],
  [/rear|face.?pull|posterior|reverse/, 'dpost', []],
  [/curl|bicip|hammer|martello/, 'bicipiti', []],
  [/lateral|delts/, 'dlat', []],
  [/military|shoulder|overhead|arnold/, 'dant', ['tricipiti']],
  [/frontal/, 'dant', []],
  [/pector|\bfly|croci|butterfly|pec.?dec/, 'petto', []],
  [/\blat\b|pull.?down|trazion|pull.?up|\bchin/, 'dorsali', ['bicipiti']],
  [/bench|chest|panca|manubri 30|push.?up/, 'petto', ['tricipiti', 'dant']],
  [/\brow|remator|pulley/, 'dorsali', ['bicipiti', 'dpost']],
];

// The group chosen by hand in the app beats the guess from the name.
export function musclesOf(ex) {
  const rule = RULES.find(([re]) => re.test((ex?.name ?? '').toLowerCase()));
  const own = ex?.muscle && ex.muscle !== 'altro' ? ex.muscle : null;
  if (rule && (!own || PARENT[rule[1]] === own)) return { direct: rule[1], indirect: rule[2] };
  const only = FINE.filter(([, , p]) => p === own);
  return { direct: only.length === 1 ? only[0][0] : 'altro', indirect: [] };
}

// Session length in minutes, from the start to the last logged set: "Termina" is often tapped much later.
// Null when it cannot be known (imported from notes, no sets, resumed another day).
export function sessionMinutes(sess, sets) {
  if (!sets?.length || /importata dalle note/i.test(sess.note || '')) return null;
  const m = (Math.max(...sets.map((s) => s.ts)) - sess.startedAt) / 60000;
  return m >= 0 && m <= BROKEN_MINUTES ? m : null;
}

const e1rm = (s) => (s.weight || 0) * (1 + s.reps / 30);   // Epley, only to compare a lift with itself
const isTB = (ex) => ex.scheme === 'topBackoff';

export function monday(ts, addWeeks = 0) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + 7 * addWeeks);   // by calendar day: safe across DST
  return d.getTime();
}

function median(xs) {
  const a = [...xs].sort((x, y) => x - y), m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// "Push A" and "Push" are the same kind of session.
export const kindOf = (s) => (s.templateId || s.templateName ? (s.templateName || '').trim().split(/\s+/)[0] : '') || 'Libera';

function exerciseRow(ex, rows, now, gymName) {
  const score = rows.map((r) => {
    const best = isTB(ex) ? r.work[0] : [...r.work].sort((a, b) => e1rm(b) - e1rm(a))[0];
    return { at: r.at, best, value: e1rm(best) };
  });
  let bestIdx = 0;
  score.forEach((p, i) => { if (p.value > score[bestIdx].value + 0.05) bestIdx = i; });
  const n = score.length, last = score[n - 1], sinceBest = n - 1 - bestIdx;
  const recent = rows.slice(-4).flatMap((r) => r.work);
  const below = ex.repMin ? rows.slice(-4).flatMap((r) => (isTB(ex) ? r.work.slice(0, 1) : r.work)).filter((s) => s.reps < ex.repMin).length : 0;
  const counted = isTB(ex) ? Math.min(4, n) : recent.length;
  // A drop is measured against the few sessions just before, not against an old record: a load
  // lowered on purpose weeks ago is not a drop.
  const lastTwo = score.slice(-2).reduce((a, p) => a + p.value, 0) / 2;
  const before = Math.max(0, ...score.slice(-6, -2).map((p) => p.value));

  // With straight sets progress can come from the later sets while the best one stays put.
  const load = rows.map((r) => r.work.reduce((a, s) => a + (s.weight || 0) * s.reps, 0));
  const moreWork = !isTB(ex) && n > 1 && load[n - 1] > Math.max(...load.slice(0, -1));

  // First working set at the top of the range: a position, not a trend, so it is kept apart from the trend.
  const paused = now - last.at > PAUSED_DAYS * DAY;
  const atMax = !paused && n >= 2 && last.best.weight != null && !!ex.repMax && rows[n - 1].work[0].reps >= ex.repMax;

  let trend;
  if (paused) trend = 'pausa';
  else if (n < 3 || !score[bestIdx].value) trend = 'pochi';
  else if (n >= 5 && sinceBest >= 2 && lastTwo <= before * 0.93) trend = 'calo';
  else if (sinceBest >= STALL) trend = moreWork ? 'sale' : 'fermo';
  else if (sinceBest <= 1) trend = 'sale';
  else trend = 'stabile';
  return {
    ex, gymName, status: atMax ? 'aumenta' : trend, trend, atMax, sinceBest, n, lastAt: last.at, last: last.best, top: rows[n - 1].work[0], bestSet: score[bestIdx].best,
    points: score.slice(-10).map((p) => p.value), below, counted, belowShare: counted ? below / counted : 0,
  };
}

// snap: a validated backup file, or the live data in the same shape. weeks: how many finished weeks the averages cover.
// live: the running week stays open until Monday (a backup made on Sunday counts that week as finished).
export function analyse(snap, weeks = 4, { live = false } = {}) {
  const { gyms, exercises, templates, sessions, sets } = snap.data;
  const now = Date.parse(snap.exportedAt) || Math.max(...sessions.map((s) => s.startedAt));
  const gymName = new Map(gyms.map((g) => [g.id, g.name]));
  const exById = new Map(exercises.map((e) => [e.id, e]));
  const work = new Map();     // sessionId -> working sets in order
  const all = new Map();      // sessionId -> every set, for the duration
  for (const s of sets) {
    if (!all.has(s.sessionId)) all.set(s.sessionId, []);
    all.get(s.sessionId).push(s);
    if (s.kind === 'warmup') continue;
    if (!work.has(s.sessionId)) work.set(s.sessionId, []);
    work.get(s.sessionId).push(s);
  }
  for (const list of work.values()) list.sort((a, b) => a.ts - b.ts);
  const done = sessions.filter((s) => work.has(s.id) && s.startedAt <= now).sort((a, b) => a.startedAt - b.startedAt);
  if (!done.length) return null;

  // Averages use finished weeks only.
  const closed = !live && new Date(now).getDay() === 0 ? monday(now, 1) : monday(now);
  const first = monday(done[0].startedAt);
  const available = Math.max(1, Math.round((closed - first) / (7 * DAY)));
  const span = Math.min(weeks, available);
  const from = monday(closed, -span);
  const inRange = done.filter((s) => s.startedAt >= from && s.startedAt < closed);

  // ---- sets per muscle and week
  const mus = new Map(FINE.map(([key, label]) => [key, { key, label, direct: 0, indirect: 0, days: new Set() }]));
  const unknown = new Set();
  for (const s of inRange) {
    for (const x of work.get(s.id)) {
      const ex = exById.get(x.exerciseId);
      const m = musclesOf(ex);
      if (m.direct === 'altro') unknown.add(ex?.name ?? 'Esercizio eliminato');
      mus.get(m.direct).direct++;
      mus.get(m.direct).days.add(s.id);
      for (const k of m.indirect) mus.get(k).indirect += 0.5;
    }
  }
  const muscles = [...mus.values()]
    .filter((m) => m.key !== 'altro' || m.direct)
    .map((m) => ({ key: m.key, label: m.label, direct: m.direct / span, indirect: m.indirect / span, perWeek: m.days.size / span }))
    .sort((a, b) => b.direct - a.direct);

  // ---- own plan: direct sets of one full round of the programme. For each planned kind: the fullest of the
  // last three sessions, so a workout cut short does not lower the plan
  const planned = [...new Set([...templates].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((t) => kindOf({ templateName: t.name })))];
  for (const m of muscles) m.plan = 0;
  for (const kind of planned) {
    const lists = done.filter((s) => kindOf(s) === kind).slice(-3).reverse().map((s) => work.get(s.id));
    for (const x of lists.sort((x, y) => y.length - x.length)[0] ?? []) {
      const m = muscles.find((y) => y.key === musclesOf(exById.get(x.exerciseId)).direct);
      if (m) m.plan++;
    }
  }

  // ---- calendar: one row per kind of session, one column per week (the running week last)
  const kinds = [...planned, ...new Set(done.map(kindOf).filter((k) => !planned.includes(k)))]
    .filter((k) => done.some((s) => kindOf(s) === k));
  const calEnd = monday(now, 1);
  const cols = [];
  for (let i = Math.max(8, span); i >= 1; i--) {
    const start = monday(calEnd, -i);
    if (start >= first) cols.push({ start, end: monday(start, 1), open: start >= closed });
  }
  const calendar = kinds.map((kind) => {
    const mine = done.filter((s) => kindOf(s) === kind);
    return { kind, planned: planned.includes(kind), lastAt: mine.at(-1).startedAt,
      count: mine.length, cells: cols.map((c) => mine.filter((s) => s.startedAt >= c.start && s.startedAt < c.end).map((s) => s.startedAt)) };
  }).filter((r) => r.planned || r.cells.some((c) => c.length));

  // ---- duration
  const minsOf = (s) => sessionMinutes(s, all.get(s.id));
  const broken = inRange.filter((s) => minsOf(s) == null && !/importata dalle note/i.test(s.note || '')).map((s) => s.startedAt);
  const duration = kinds.map((kind) => {
    const xs = inRange.filter((s) => kindOf(s) === kind).map(minsOf).filter((m) => m != null);
    return xs.length ? { kind, n: xs.length, median: median(xs), min: Math.min(...xs), max: Math.max(...xs) } : null;
  }).filter(Boolean);

  // ---- exercises
  const byEx = new Map();
  for (const s of done) {
    const m = new Map();
    for (const x of work.get(s.id)) { if (!m.has(x.exerciseId)) m.set(x.exerciseId, []); m.get(x.exerciseId).push(x); }
    for (const [id, list] of m) { if (!byEx.has(id)) byEx.set(id, []); byEx.get(id).push({ at: s.startedAt, work: list }); }
  }
  const rows = [...byEx].filter(([id]) => exById.has(id) && !exById.get(id).archived)
    .map(([id, list]) => exerciseRow(exById.get(id), list, now, gymName.get(exById.get(id).gymId) ?? ''));

  const out = {
    now, from, to: closed - 1, weeks: span, fullWeeks: closed > first, perWeek: inRange.length / span, sessions: inRange.length,
    gyms: [...gyms].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)), muscles, unknown: [...unknown], cols, calendar, duration, broken, rows,
  };
  out.priorities = priorities(out);
  return out;
}

// At most three things to decide, most important first. Each one carries the number behind it.
function priorities(a) {
  const out = [];
  const names = (rows) => rows.slice(0, 3).map((r) => `${r.ex.name} (${r.gymName})`).join(', ') + (rows.length > 4 ? ` e altri ${rows.length - 3}` : rows.length > 3 ? ' e un altro' : '');
  const down = a.rows.filter((r) => r.status === 'calo');
  if (down.length) out.push({ tone: 'bad', tag: 'In calo', title: names(down), text: 'Le ultime due volte almeno il 7% sotto le sedute precedenti. Controlla recupero e tecnica prima di insistere.' });

  const closedIdx = a.cols.map((c, i) => [c, i]).filter(([c]) => !c.open).slice(-4).map(([, i]) => i);
  const missed = a.calendar.filter((r) => r.planned)
    .map((r) => ({ ...r, hit: closedIdx.filter((i) => r.cells[i].length).length }))
    .filter((r) => closedIdx.length >= 3 && r.hit <= closedIdx.length / 2).sort((x, y) => x.hit - y.hit)[0];
  if (missed) {
    const days = Math.floor((a.now - missed.lastAt) / DAY);
    out.push({ tone: 'bad', tag: 'Costanza', title: `${missed.kind}: ${missed.hit} settimane su ${closedIdx.length}`,
      text: `Ultima volta ${days} giorni prima di questo backup. Mettila per prima nella prossima settimana.` });
  }

  const still = a.rows.filter((r) => r.status === 'fermo').sort((x, y) => y.sinceBest - x.sinceBest);
  if (still.length) {
    const heavy = still.filter((r) => r.belowShare >= 0.5);
    out.push({ tone: 'warn', tag: 'Fermi', title: names(still),
      text: `Nessun miglioramento da almeno ${STALL} sedute.${heavy.length ? ` Almeno metà delle serie sotto il range in ${names(heavy)}: prova a scalare il carico di circa il 10%.` : ''}` });
  }

  const long = a.duration.filter((d) => d.n >= 2 && Math.round(d.median) > MAX_MINUTES).sort((x, y) => y.median - x.median)[0];
  if (long) out.push({ tone: 'warn', tag: 'Durata', title: `${long.kind}: di solito ${Math.round(long.median)} minuti`, text: `Il tuo limite è ${MAX_MINUTES}. Accorcia i recuperi sull'isolamento o togli un esercizio.` });

  const up = a.rows.filter((r) => r.status === 'aumenta');
  if (up.length) out.push({ tone: 'good', tag: 'Aumenta', title: names(up), text: 'La prima serie ha raggiunto il massimo del range: sali di un incremento.' });
  return out.slice(0, 3);
}
