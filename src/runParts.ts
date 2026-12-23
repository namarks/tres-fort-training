/**
 * The running and walking parts of a run (docs/plans/run-detail-charts P9),
 * found from its own distance over moving time, planned or not, so a walked
 * last mile doesn't bury the pace of the miles that were run. Pure: no D1,
 * no network.
 *
 * Nothing here changes what was recorded. The parts always add up to the
 * activity's own time and distance, which stay stored and shown as they
 * were; the parts only say which stretches of it were walked.
 *
 * How a stretch is judged: its speed, never effort or heart rate, against
 * the member's own faster running that day (a jogger's jog is not a walk)
 * and against a speed few people walk at. A run with no walking has no
 * parts, and neither has one whose speed can't be told apart. A recording
 * that was walked throughout is one walking part, so it never shows a
 * running pace.
 *
 * iOS finds the same parts for a run just recorded, before it uploads
 * (`RunParts.swift`); `ios/TresFortTests/Fixtures/RunParts.json` is the
 * contract between the two.
 */

import type { ActivityStreams } from './activityStreams';
import type { FitActivity } from './fitFile';

export type RunPartKind = 'run' | 'walk';

export interface RunPart {
  kind: RunPartKind;
  /** Moving seconds from the start of the activity. */
  start_s: number;
  moving_s: number;
  distance_m: number;
}

/** Meters covered by `t` moving seconds after the start. */
export interface DistancePoint {
  t: number;
  d: number;
}

export const RUN_PARTS_RULES = {
  /** Speed is read every this many seconds, */
  stepSeconds: 5,
  /** over this many seconds around the reading, which calms GPS noise. */
  windowSeconds: 20,
  /** Few people walk faster (12:46 a mile, 7:56 a km). */
  fastestWalkMps: 2.1,
  /** Walking is also well under the member's faster running that day. */
  walkShareOfRunning: 0.75,
  /** With no stretch faster than this (14:54 a mile, 9:16 a km), the whole
   * activity was a walk. */
  slowestRunMps: 1.8,
  /** A shorter burst inside a walk is a GPS jump or a road crossing. */
  shortestRunSeconds: 20,
  /** A shorter slow stretch inside a run is a corner, a hill or a light. */
  shortestWalkSeconds: 45,
  /** Under this much running the activity was a walk. */
  leastRunningSeconds: 60,
  /** Too short to tell. */
  leastSeconds: 120,
  leastMeters: 200,
  /** How far the track's totals may be from the activity's own. */
  totalsTolerance: 0.1,
  /** More parts than this is noise, not a workout. */
  mostParts: 100,
} as const;

/** The share of readings that are slower than a run's faster running. */
const FASTER_RUNNING = 0.9;

const round = (value: number, places: number) => {
  const f = 10 ** places;
  return Math.round(value * f) / f;
};

/**
 * The parts of one activity, in order, or null when it has none worth
 * telling apart: it was run throughout, it is too short, or its track
 * doesn't match its totals. `points` are in time order on the moving clock;
 * ones that go backwards are skipped. `totals` are the activity's own
 * moving time and distance, which the parts add up to.
 */
export function findRunParts(
  points: readonly DistancePoint[],
  totals: { moving_s: number; distance_m: number },
): RunPart[] | null {
  const rules = RUN_PARTS_RULES;
  const track: DistancePoint[] = [{ t: 0, d: 0 }];
  for (const p of points) {
    const last = track[track.length - 1]!;
    if (!Number.isFinite(p.t) || !Number.isFinite(p.d) || p.t <= last.t || p.d < last.d) continue;
    track.push({ t: p.t, d: p.d });
  }
  const end = track[track.length - 1]!;
  if (!(totals.moving_s >= rules.leastSeconds) || !(totals.distance_m >= rules.leastMeters)) return null;
  if (end.t < rules.leastSeconds || end.d < rules.leastMeters) return null;
  if (Math.abs(end.t / totals.moving_s - 1) > rules.totalsTolerance
    || Math.abs(end.d / totals.distance_m - 1) > rules.totalsTolerance) return null;

  // Meters at any moving second, read in order.
  let cursor = 0;
  const metersAt = (t: number): number => {
    if (t <= 0) return 0;
    if (t >= end.t) return end.d;
    while (track[cursor]!.t > t) cursor -= 1;
    while (track[cursor + 1]!.t < t) cursor += 1;
    const a = track[cursor]!;
    const b = track[cursor + 1]!;
    return a.d + (b.d - a.d) * ((t - a.t) / (b.t - a.t));
  };

  const count = Math.max(1, Math.floor(end.t / rules.stepSeconds));
  const speeds: number[] = [];
  for (let i = 0; i < count; i++) {
    const middle = (i + 0.5) * rules.stepSeconds;
    const from = Math.max(0, middle - rules.windowSeconds / 2);
    const to = Math.min(end.t, middle + rules.windowSeconds / 2);
    speeds.push((metersAt(to) - metersAt(from)) / (to - from));
  }
  const faster = [...speeds].sort((a, b) => a - b)[Math.min(count - 1, Math.floor(count * FASTER_RUNNING))]!;
  const walk: RunPart[] = [{
    kind: 'walk', start_s: 0, moving_s: Math.round(totals.moving_s), distance_m: round(totals.distance_m, 1),
  }];
  if (faster < rules.slowestRunMps) return walk;

  const limit = Math.min(rules.fastestWalkMps, rules.walkShareOfRunning * faster);
  const walking = speeds.map((speed) => speed < limit);
  // Bursts first, so a walk with a GPS jump in it stays one walk.
  absorb(walking, false, rules.shortestRunSeconds / rules.stepSeconds);
  absorb(walking, true, rules.shortestWalkSeconds / rules.stepSeconds);
  if (!walking.includes(true)) return null;
  const ran = walking.filter((w) => !w).length * rules.stepSeconds;
  if (ran < rules.leastRunningSeconds) return walk;

  // Where each stretch ends on the track, scaled to the activity's totals
  // and rounded as running totals, so the parts add up exactly.
  const starts = sharpen(walking, (cell) => (
    (metersAt((cell + 1) * rules.stepSeconds) - metersAt(cell * rules.stepSeconds)) / rules.stepSeconds
  ));
  const parts: RunPart[] = [];
  let startS = 0;
  let startM = 0;
  for (let p = 0; p < starts.length; p++) {
    const last = p + 1 === starts.length;
    const t = last ? end.t : starts[p + 1]!.cell * rules.stepSeconds;
    const endS = last ? Math.round(totals.moving_s) : Math.round(t * (totals.moving_s / end.t));
    const endM = round(last ? totals.distance_m : metersAt(t) * (totals.distance_m / end.d), 1);
    parts.push({
      kind: starts[p]!.kind, start_s: startS, moving_s: endS - startS, distance_m: round(endM - startM, 1),
    });
    startS = endS;
    startM = endM;
  }
  return parts.length <= rules.mostParts ? parts : null;
}

/**
 * Where each stretch starts, in cells. Reading speed over a window blurs the
 * moment a walk turned into a run by a few seconds, which would slow every
 * repeat of an interval run. So each change moves up to two cells to where
 * the unblurred speeds split best: least squared distance from the mean on
 * either side.
 */
function sharpen(walking: readonly boolean[], speedOf: (cell: number) => number): { kind: RunPartKind; cell: number }[] {
  const starts: { kind: RunPartKind; cell: number }[] = [];
  walking.forEach((w, i) => {
    if (i === 0 || w !== walking[i - 1]) starts.push({ kind: w ? 'walk' : 'run', cell: i });
  });
  const spread = (from: number, to: number) => {
    let sum = 0;
    let squares = 0;
    for (let i = from; i < to; i++) {
      const v = speedOf(i);
      sum += v;
      squares += v * v;
    }
    return squares - (sum * sum) / (to - from);
  };
  for (let p = 1; p < starts.length; p++) {
    const at = starts[p]!.cell;
    const from = Math.max(starts[p - 1]!.cell, at - 4);
    const to = Math.min(starts[p + 1]?.cell ?? walking.length, at + 4);
    let best = at;
    let least = Infinity;
    for (const shift of [0, -1, 1, -2, 2]) {
      const cell = at + shift;
      if (cell <= from || cell >= to) continue;
      const error = spread(from, cell) + spread(cell, to);
      // A tie, as rounding leaves it, keeps the smaller move.
      if (error < least - 1e-6) {
        least = error;
        best = cell;
      }
    }
    starts[p]!.cell = best;
  }
  return starts;
}

/** Flip each stretch of `value` shorter than `cells` to its surroundings. */
function absorb(walking: boolean[], value: boolean, cells: number): void {
  for (let i = 0; i < walking.length;) {
    let j = i;
    while (j < walking.length && walking[j] === walking[i]) j += 1;
    if (walking[i] === value && j - i < cells && j - i < walking.length) walking.fill(!value, i, j);
    i = j;
  }
}

/** Distance over moving time from an activity's chart series, whose points
 * each hold the distance at the end of their stretch. */
export function distancePointsFromStreams(streams: ActivityStreams | null): DistancePoint[] {
  if (!streams?.distance_m || streams.t.length < 2) return [];
  const width = streams.t[1]! - streams.t[0]!;
  return streams.distance_m.flatMap((d, i) => (
    d === null ? [] : [{ t: Math.min(streams.moving_s, (i + 1) * width), d }]
  ));
}

/** Which rules found stored parts. Raise it when RUN_PARTS_RULES or
 * findRunParts change, so stored runs are looked at again. */
export const RUN_PARTS_VERSION = 1;

/** What stored parts were found from: `track` names the route or stream. */
export function runPartsKey(
  track: string, totals: { moving_time_sec: number | null; distance_m: number | null },
): string {
  return `${RUN_PARTS_VERSION}|${track}|${totals.moving_time_sec ?? ''}|${totals.distance_m ?? ''}`;
}

/** A run's parts as stored, from a track that names itself `track`. */
export function storedRunParts(
  track: string,
  points: readonly DistancePoint[],
  totals: { moving_time_sec: number | null; distance_m: number | null },
): { parts: string | null; key: string } {
  const found = totals.moving_time_sec !== null && totals.distance_m !== null
    ? findRunParts(points, { moving_s: totals.moving_time_sec, distance_m: totals.distance_m })
    : null;
  return { parts: found && JSON.stringify(found), key: runPartsKey(track, totals) };
}

/** Parts found in one copy of a run, as stored, put on another copy's totals:
 * a file's parts on the intervals.icu copy of the same run. Null when there
 * are none, or the two copies' totals are too far apart. */
export function scaleRunParts(
  stored: string | null, totals: { moving_time_sec: number | null; distance_m: number | null },
): string | null {
  if (!stored || totals.moving_time_sec === null || totals.distance_m === null) return null;
  const parts = JSON.parse(stored) as RunPart[];
  const seconds = parts.reduce((s, p) => s + p.moving_s, 0);
  const meters = parts.reduce((m, p) => m + p.distance_m, 0);
  const tolerance = RUN_PARTS_RULES.totalsTolerance;
  if (!(Math.abs(seconds / totals.moving_time_sec - 1) <= tolerance)
    || !(Math.abs(meters / totals.distance_m - 1) <= tolerance)) return null;
  let t = 0;
  let d = 0;
  let startS = 0;
  let startM = 0;
  return JSON.stringify(parts.map((part, i): RunPart => {
    t += part.moving_s;
    d += part.distance_m;
    const last = i + 1 === parts.length;
    const endS = Math.round(last ? totals.moving_time_sec! : t * (totals.moving_time_sec! / seconds));
    const endM = round(last ? totals.distance_m! : d * (totals.distance_m! / meters), 1);
    const scaled: RunPart = {
      kind: part.kind, start_s: startS, moving_s: endS - startS, distance_m: round(endM - startM, 1),
    };
    startS = endS;
    startM = endM;
    return scaled;
  }));
}

/** The parts of a run in a `.fit` file, from its own distance records, whose
 * clock is timer time. Null for anything else, or a file without them. */
export function fitRunParts(fit: FitActivity): { parts: string | null; key: string } | null {
  if (fit.kind !== 'run' || fit.distance.length === 0) return null;
  return storedRunParts('file', fit.distance.map((r) => ({ t: r.t, d: r.v })), {
    moving_time_sec: fit.timer_sec === null ? null : Math.round(fit.timer_sec), distance_m: fit.distance_m,
  });
}
