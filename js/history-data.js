// Numbers behind the Storico screens: pure functions over the training log, no DOM, no storage.
// Same rules everywhere: a lift is compared only with itself, in the same gym, on its first working set.

import { kindOf, monday, sessionMinutes } from './overview-data.js';

const isWork = (s) => s.kind !== 'warmup';

// All sets grouped once: Map(sessionId -> Map(exerciseId -> sets in order)).
export function indexSets(sets) {
  const out = new Map();
  for (const s of [...sets].sort((a, b) => a.ts - b.ts)) {
    if (!out.has(s.sessionId)) out.set(s.sessionId, new Map());
    const m = out.get(s.sessionId);
    if (!m.has(s.exerciseId)) m.set(s.exerciseId, []);
    m.get(s.exerciseId).push(s);
  }
  return out;
}

// Exercise -> its sessions, oldest first: Map(exerciseId -> [{ session, work }]).
function exposures(sessions, index) {
  const out = new Map();
  for (const session of [...sessions].sort((a, b) => a.startedAt - b.startedAt)) {
    for (const [exId, sets] of index.get(session.id) ?? []) {
      const work = sets.filter(isWork);
      if (!work.length) continue;
      if (!out.has(exId)) out.set(exId, []);
      out.get(exId).push({ session, work });
    }
  }
  return out;
}

// A record: a weight never beaten before, lifted for the first time for at least the minimum reps of the range.
// Counted from the third session of an exercise: before that almost everything would be one.
// Returns Map(sessionId -> Map(exerciseId -> set)).
export function records(sessions, index, exercises) {
  const out = new Map();
  for (const [exId, rows] of exposures(sessions, index)) {
    const min = exercises.get(exId)?.repMin ?? 1;
    let maxAny = 0, maxIn = 0;
    rows.forEach(({ session, work }, i) => {
      const best = work.filter((s) => s.reps >= min).sort((a, b) => b.weight - a.weight || b.reps - a.reps)[0];
      if (i >= 2 && best && best.weight >= maxAny && best.weight > maxIn) {
        if (!out.has(session.id)) out.set(session.id, new Map());
        out.get(session.id).set(exId, best);
      }
      maxAny = Math.max(maxAny, ...work.map((s) => s.weight || 0));
      if (best) maxIn = Math.max(maxIn, best.weight || 0);
    });
  }
  return out;
}

// First working set against the first working set of the time before.
//   up:   more weight staying in the range, or same weight and more reps
//   same: same weight and at most one rep less, or more weight but still below the range
//   reset: less weight after a set below the range (what the app itself suggests): neither better nor worse
//   down: anything else
export function compareSets(ex, now, before) {
  if (!now) return null;
  if (!before) return 'new';
  const w = (now.weight || 0) - (before.weight || 0), r = now.reps - before.reps, min = ex?.repMin ?? 1;
  if (w > 1e-6) return now.reps >= min ? 'up' : 'same';
  if (w < -1e-6) return before.reps < min ? 'reset' : 'down';
  return r > 0 ? 'up' : r >= -1 ? 'same' : 'down';
}

// Every session with what the lists show: [{ session, kind, minutes, sets, recs, rows: [{ ex id, first, prev, cmp }] }], newest first.
export function sessionRows(sessions, index, exercises) {
  const recs = records(sessions, index, exercises);
  const prevOf = new Map();   // exerciseId -> first working set of the session before
  const out = [];
  for (const session of [...sessions].sort((a, b) => a.startedAt - b.startedAt)) {
    const byEx = index.get(session.id) ?? new Map();
    const all = [...byEx.values()].flat();
    const rows = [];
    for (const [exId, list] of byEx) {
      const first = list.find(isWork);
      if (!first) continue;
      const prev = prevOf.get(exId) ?? null;
      rows.push({ exId, first, prev, cmp: compareSets(exercises.get(exId), first, prev) });
      prevOf.set(exId, first);
    }
    const count = (c) => rows.filter((r) => r.cmp === c).length;
    out.push({
      session, kind: kindOf(session), minutes: sessionMinutes(session, all), sets: all.filter(isWork).length, rows,
      recs: recs.get(session.id) ?? new Map(), up: count('up'), same: count('same') + count('reset'), down: count('down'),
    });
  }
  return out.reverse();
}

// Sessions by week, newest first, weeks without training included: [{ start, end, open, items, count }].
// count: finished sessions with at least one working set, the ones that go towards the weekly goal.
export function byWeek(rows, now) {
  if (!rows.length) return [];
  const first = monday(rows.at(-1).session.startedAt), current = monday(now), out = [];
  for (let start = monday(Math.max(now, rows[0].session.startedAt)); start >= first; start = monday(start, -1)) {
    const end = monday(start, 1);
    const items = rows.filter((r) => r.session.startedAt >= start && r.session.startedAt < end);
    out.push({ start, end, open: start >= current, items, count: items.filter((r) => r.session.finishedAt && r.sets).length });
  }
  return out;
}
