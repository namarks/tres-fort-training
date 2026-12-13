import { asEncodedRoute, decodeRoute, MAX_ROUTE_POINTS } from '../../src/activityRoute';
import { buildRouteCourse, distanceMeters, matchRouteCourse, type RouteCoordinate, type RouteCourseGeometry,
  type RouteCourseSelection } from '../../src/routeRecords';
import type { RouteEvidence, SavedRoute } from './routeRecordsApi';
import type { SegmentPreview } from './segmentStreets';

export interface RouteSuggestion {
  activity_id: string;
  evidence_hash: string;
  sport: RouteEvidence['sport'];
  selection: RouteCourseSelection;
  course: RouteCourseGeometry;
  activity_count: number;
  best_ms: number;
  preview?: SegmentPreview;
}

const STEP = 25;
const MIN_ACTIVITIES = 3;
const MIN_RIDE_SECTION = 750;
const MIN_TRAIL_SECTION = 300;
export const MAX_SUGGESTIONS = 5;
const RAD = Math.PI / 180;
const delta = (a: number, b: number) => (b - a + 540) % 360 - 180;
interface Sample extends RouteCoordinate { meters: number; heading: number }
interface Track { source: RouteEvidence; index: number; samples: Sample[]; length: number }
interface Proposal { source: RouteEvidence; selection: RouteCourseSelection; support: number; length: number; samples: Sample[] }

function bearing(a: RouteCoordinate, b: RouteCoordinate) {
  return Math.atan2(delta(a.lon, b.lon) * Math.cos(a.lat * RAD), b.lat - a.lat);
}

// Sample by distance, so sampling rate and speed don't affect popularity.
// Keep offsets in the source track's coordinates for the regular editor.
function sample(points: readonly RouteCoordinate[]) {
  const samples: Sample[] = [];
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const step = distanceMeters(a, b);
    // Leave a hole for jumps, including corrupt continent-sized edges.
    if (step > 0 && step <= 61) {
      for (let m = Math.ceil(length / STEP) * STEP; m < length + step; m += STEP) {
        const f = (m - length) / step;
        samples.push({ lat: a.lat + (b.lat - a.lat) * f, lon: (a.lon + delta(a.lon, b.lon) * f + 540) % 360 - 180,
          meters: m, heading: bearing(a, b) });
      }
    }
    length += step;
  }
  for (let i = 1; i < samples.length - 1; i++) {
    samples[i]!.heading = bearing(samples[i - 1]!, samples[i + 1]!);
  }
  return { samples, length };
}

// Use a grid to find nearby samples, then check direction and lateral
// separation. A vote here is only a hint, never a timed match.
function popularity(tracks: Track[]) {
  const grid = new Map<number, { point: Sample; id: string }[]>();
  const cell = (p: Sample, dy = 0, dx = 0) => {
    const y = Math.floor(p.lat * 111195 / 36) + dy;
    const columns = Math.max(1, Math.round(360 * 111195 * Math.cos((y + 0.5) * 36 / 111195 * RAD) / 36));
    const x = (Math.floor((p.lon + 180) * columns / 360) + dx + columns) % columns;
    return y * 2_000_000 + x;
  };
  for (const { source, samples } of tracks) {
    for (const p of samples) {
      const key = cell(p);
      let bucket = grid.get(key);
      if (!bucket) grid.set(key, bucket = []);
      bucket.push({ point: p, id: source.activity_id });
    }
  }
  return (p: Sample) => {
    const ids = new Set<string>();
    const east = Math.sin(p.heading), north = Math.cos(p.heading);
    const scale = Math.cos(p.lat * RAD) * 111195;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const { point: q, id } of grid.get(cell(p, dy, dx)) ?? []) {
          if (ids.has(id) || Math.cos(q.heading - p.heading) < 0.5) continue;
          const x = delta(p.lon, q.lon) * scale, y = (q.lat - p.lat) * 111195;
          if (Math.abs(x * north - y * east) <= 13 && Math.abs(x * east + y * north) <= STEP * 0.65) ids.add(id);
        }
      }
    }
    return ids.size;
  };
}

function proposals(tracks: Track[], includeShortRides: boolean) {
  const support = popularity(tracks);
  const out: Proposal[] = [];
  for (const { source, samples, index, length } of tracks) {
    if (samples.length < 6) continue;
    const counts = samples.map(support);
    if (length >= 150 && distanceMeters(samples[0]!, samples.at(-1)!) < 40 && counts[0]! >= MIN_ACTIVITIES) {
      out.push({ source, selection: { kind: 'loop', track_index: index, start_m: 0 }, support: counts[0]!, length, samples });
    }
    const min = source.sport === 'run' ? 300 : MIN_RIDE_SECTION;
    // Trim the edges of common corridors (different approaches/exits). Try
    // shorter windows too, in case a longer one crosses a gap or a turnback.
    const add = (start: number, end: number, minimum = min) => {
      const size = (end - start) * STEP;
      if (size < minimum) return;
      const first = samples[start]!, last = samples[end]!;
      if (!first || !last || last.meters - first.meters !== size) return;
      let votes = Infinity;
      for (let i = start; i <= end; i++) {
        votes = Math.min(votes, counts[i]!);
      }
      if (votes >= MIN_ACTIVITIES) out.push({ source, support: votes, length: size, samples: samples.slice(start, end + 1),
        selection: { kind: 'section', track_index: index, start_m: first.meters, end_m: last.meters } });
    };
    for (let begin = 0; begin < counts.length;) {
      if (counts[begin]! < MIN_ACTIVITIES) { begin++; continue; }
      let end = begin;
      while (end + 1 < counts.length && counts[end + 1]! >= MIN_ACTIVITIES
        && samples[end + 1]!.meters - samples[end]!.meters === STEP) end++;
      const span = (end - begin) * STEP;
      // Short shared stretches can be entire mountain bike trails. Keep
      // ordinary ride windows intact and require map confirmation below.
      const minimum = includeShortRides && span < min ? MIN_TRAIL_SECTION : min;
      const trim = Math.min(3, Math.floor((span - minimum) / 2 / STEP));
      if (span >= minimum) add(begin + trim, end - trim, minimum);
      for (const size of (source.sport === 'run' ? [400, 800, 1600, 3000] : [1000, 2000, 5000, 10000])) {
        for (let from = begin + 1; from + size / STEP < end; from += size / STEP / 2) add(from, from + size / STEP);
      }
      begin = end + 1;
    }
  }
  return out;
}

// A saved loop covers sections along it, but a short saved section shouldn't
// hide a full loop. Test coverage in the direction of the proposed course.
function coveredBy(path: Sample[], other: Sample[]) {
  if (!path.length) return false;
  let shared = 0, tested = 0;
  for (let i = 0; i < path.length; i += Math.ceil(path.length / 16)) {
    const p = path[i]!;
    tested++;
    if (other.some(q => Math.abs(p.lat - q.lat) < 0.00025 && Math.cos(p.heading - q.heading) > 0.5
      && distanceMeters(p, q) < 22)) shared++;
  }
  return shared / tested >= 0.5;
}

function overlaps(a: Sample[], b: Sample[]) {
  return a.length <= b.length ? coveredBy(a, b) : coveredBy(b, a);
}

const score = (count: number, length: number, loop: boolean) => count * (loop ? 1.5 : 1) * Math.min(2, (length / 400) ** 0.25);

export function needsTrailMatch({ sport, selection }: Pick<RouteSuggestion, 'sport' | 'selection'>) {
  return sport === 'ride' && selection.kind === 'section' && selection.end_m! - selection.start_m < MIN_RIDE_SECTION;
}

function forSport(history: RouteEvidence[], saved: readonly SavedRoute[], includeShortRides: boolean) {
  if (history.length < MIN_ACTIVITIES) return [];
  const sport = history[0]!.sport;
  const tracks = history.flatMap(source => decodeRoute(source.route).map((track, index) =>
    ({ source, index, ...sample(track) })));
  const existing = saved.filter(s => s.sport === sport).map(s => sample(s.points).samples);
  // Use spare validation budget and spare cards only. Even a frequently
  // repeated short road must not displace an eligible longer suggestion.
  const priorityFor = (selection: RouteCourseSelection, count: number, length: number) => {
    const rank = score(count, length, selection.kind === 'loop');
    // Map the secondary tier into (0, 1), preserving its internal order.
    return needsTrailMatch({ sport, selection }) ? rank / (1 + rank) : rank;
  };
  const ranked = proposals(tracks, includeShortRides).map(p => ({ ...p, priority: priorityFor(p.selection, p.support, p.length) }))
    .sort((a, b) => b.priority - a.priority);
  const found: { item: RouteSuggestion; samples: Sample[]; rank: number }[] = [];
  let builds = 0, comparisons = 0;
  for (const { source, selection, samples: rough, priority } of ranked) {
    if (comparisons >= 48 || builds >= 300) break;
    // Saved routes and weaker variations must not use up the validation
    // budget before a less common, distinct route can even be considered.
    if (existing.some(s => coveredBy(rough, s))) continue;
    // Course compaction can change measured length by a few metres.
    if (found.some(s => s.rank * 1.01 >= priority && overlaps(s.samples, rough))) continue;
    builds++;
    let course: RouteCourseGeometry;
    try { course = buildRouteCourse(source.route, selection); }
    catch { continue; }
    const { samples } = sample(course.points);
    if (existing.some(s => coveredBy(samples, s))) continue;
    comparisons++;
    let count = 0, best = Infinity;
    for (const other of history) {
      const attempts = matchRouteCourse(course, other.route);
      if (!attempts.length) continue;
      count++;
      for (const a of attempts) best = Math.min(best, a.elapsed_ms);
    }
    if (count < MIN_ACTIVITIES) continue;
    const item = { activity_id: source.activity_id, evidence_hash: source.evidence_hash, sport, selection, course,
      activity_count: count, best_ms: best };
    found.push({ item, samples, rank: priorityFor(selection, count, course.distance_m) });
  }
  const distinct: typeof found = [];
  for (const result of found.sort((a, b) => b.rank - a.rank)) {
    if (!distinct.some(s => overlaps(s.samples, result.samples))) distinct.push(result);
    // Keep short candidates in reserve until the map has ruled out roads.
    // The comparison budget above already bounds this set.
    if (distinct.length === MAX_SUGGESTIONS && !needsTrailMatch(result.item)) break;
  }
  return distinct;
}

export function detectRouteSuggestions(evidence: readonly RouteEvidence[], saved: readonly SavedRoute[] = [],
  { includeShortRides = false } = {}): RouteSuggestion[] {
  const seen = new Set<string>();
  const history = evidence.filter(e => {
    if (seen.has(e.activity_id) || e.timing !== 'recorded' || !asEncodedRoute(e.route)
      || e.route.dt.length > MAX_ROUTE_POINTS || e.route.dt.some((dt, i) => i > 0 && dt <= 0)) return false;
    seen.add(e.activity_id);
    return true;
  });
  const ranked = (['run', 'ride'] as const).flatMap(sport => forSport(history.filter(e => e.sport === sport), saved, includeShortRides))
    .sort((a, b) => b.rank - a.rank).map(s => s.item);
  const last = ranked[MAX_SUGGESTIONS - 1];
  return last && !needsTrailMatch(last) ? ranked.slice(0, MAX_SUGGESTIONS) : ranked;
}
