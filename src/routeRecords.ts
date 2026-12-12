import { asEncodedRoute, decodeRoute, MAX_ROUTE_POINTS, type EncodedRoute, type RoutePoint } from './activityRoute';

export interface RouteCoordinate { lat: number; lon: number }
export interface RouteCourseGeometry {
  kind: 'section' | 'loop';
  points: RouteCoordinate[];
  distance_m: number;
}
export interface RouteCourseSelection {
  kind: 'section' | 'loop';
  track_index: number;
  start_m: number;
  end_m?: number;
  reverse?: boolean;
}
export interface RouteCourseAttempt {
  start_ms: number;
  end_ms: number;
  elapsed_ms: number;
  ordinal: number;
}

/** Bump whenever eligibility, geometry or crossing rules change. */
export const ROUTE_MATCHER_VERSION = 1;

const EARTH_M = 6_371_008.8;
const RAD = Math.PI / 180;
const CORRIDOR_M = 12;
const MAX_STEP_M = 60;
const MAX_STEP_MS = 15_000;
const MAX_SPEED_MPS = 55;
const MAX_COURSE_POINTS = 4096;
const MAX_COURSE_M = 100_000;
const MIN_SECTION_M = 50;
const MIN_LOOP_M = 150;
const CLOSE_M = 12;
const GRID_M = 24;
const BACKTRACK_M = 10;

const longitudeDelta = (a: number, b: number) => ((b - a + 540) % 360) - 180;
const coordinate = (p: RouteCoordinate): RouteCoordinate => ({ lat: p.lat, lon: p.lon });
const validCoordinate = (p: RouteCoordinate) => Number.isFinite(p.lat) && Math.abs(p.lat) < 85
  && Number.isFinite(p.lon) && Math.abs(p.lon) <= 180;

export function distanceMeters(a: RouteCoordinate, b: RouteCoordinate): number {
  const dlat = (b.lat - a.lat) * RAD;
  const dlon = longitudeDelta(a.lon, b.lon) * RAD;
  const h = Math.sin(dlat / 2) ** 2
    + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dlon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}

export function routeLengthMeters(points: readonly RouteCoordinate[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += distanceMeters(points[i - 1]!, points[i]!);
  return length;
}

function interpolate(a: RouteCoordinate, b: RouteCoordinate, f: number): RouteCoordinate {
  return { lat: a.lat + (b.lat - a.lat) * f, lon: ((a.lon + longitudeDelta(a.lon, b.lon) * f + 540) % 360) - 180 };
}

interface Line { points: readonly RouteCoordinate[]; distances: number[]; length: number }
function line(points: readonly RouteCoordinate[]): Line {
  const distances = [0];
  for (let i = 1; i < points.length; i++) distances.push(distances[i - 1]! + distanceMeters(points[i - 1]!, points[i]!));
  return { points, distances, length: distances[distances.length - 1]! };
}
function positionAt(path: Line, distance: number): RouteCoordinate {
  if (distance <= 0) return coordinate(path.points[0]!);
  if (distance >= path.length) return coordinate(path.points[path.points.length - 1]!);
  let low = 0;
  let high = path.distances.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >>> 1;
    if (path.distances[mid]! <= distance) low = mid; else high = mid;
  }
  const span = path.distances[high]! - path.distances[low]!;
  return interpolate(path.points[low]!, path.points[high]!, span > 0 ? (distance - path.distances[low]!) / span : 0);
}

/** Clamps to the ends. Distances are meters along this ordered path. */
export function pointAlong(points: readonly RouteCoordinate[], distance: number): RouteCoordinate {
  if (points.length === 0 || !Number.isFinite(distance)) throw new Error('Choose a position on a recorded route.');
  return positionAt(line(points), distance);
}

function sliceLine(path: Line, start: number, end: number): RouteCoordinate[] {
  const points = [positionAt(path, start)];
  for (let i = 1; i < path.points.length - 1; i++) {
    if (path.distances[i]! > start && path.distances[i]! < end) points.push(coordinate(path.points[i]!));
  }
  points.push(positionAt(path, end));
  return points;
}

interface XY { x: number; y: number }
function projection(origin: RouteCoordinate): (p: RouteCoordinate) => XY {
  const scale = Math.cos(origin.lat * RAD);
  return (p) => ({ x: longitudeDelta(origin.lon, p.lon) * RAD * EARTH_M * scale, y: (p.lat - origin.lat) * RAD * EARTH_M });
}
const xyDistance = (a: XY, b: XY) => Math.hypot(b.x - a.x, b.y - a.y);
interface Gate { point: XY; dx: number; dy: number }
function gateAt(path: Line, distance: number, project: (p: RouteCoordinate) => XY, loop: boolean): Gate {
  const at = (s: number) => project(positionAt(path, loop ? (s + path.length) % path.length : Math.max(0, Math.min(path.length, s))));
  const before = at(distance - 5);
  const after = at(distance + 5);
  const size = xyDistance(before, after);
  if (size < 1) throw new Error('The start or finish turns back on itself. Choose another position.');
  return { point: project(positionAt(path, distance)), dx: (after.x - before.x) / size, dy: (after.y - before.y) / size };
}
function crossing(a: XY, b: XY, gate: Gate, width = CORRIDOR_M): number | null {
  const alongA = (a.x - gate.point.x) * gate.dx + (a.y - gate.point.y) * gate.dy;
  const alongB = (b.x - gate.point.x) * gate.dx + (b.y - gate.point.y) * gate.dy;
  if (alongA > 1e-6 || alongB < -1e-6 || alongB - alongA < 0.05) return null;
  const fraction = Math.max(0, Math.min(1, -alongA / (alongB - alongA)));
  const x = a.x + (b.x - a.x) * fraction - gate.point.x;
  const y = a.y + (b.y - a.y) * fraction - gate.point.y;
  return Math.abs(x * -gate.dy + y * gate.dx) <= width ? fraction : null;
}

function checkedTracks(route: EncodedRoute): RoutePoint[][] {
  if (!asEncodedRoute(route) || route.dt.length > MAX_ROUTE_POINTS || route.start_ms < 0 || route.dt.some((dt) => dt < 0)) {
    throw new Error('This activity does not have a usable recorded route.');
  }
  const tracks = decodeRoute(route);
  if (tracks.some((track) => track.some((p) => !validCoordinate(p) || !Number.isSafeInteger(p.t)))) {
    throw new Error('This activity has invalid GPS positions or times.');
  }
  return tracks;
}

/** Keep turns, removing only locally near-collinear points. Input size, edge
 * lengths and output size are bounded before building the spatial index. */
function compact(points: readonly RouteCoordinate[]): RouteCoordinate[] {
  const project = projection(points[0]!);
  const kept: RouteCoordinate[] = [];
  for (const p of points) {
    if (kept.length && distanceMeters(kept[kept.length - 1]!, p) < 0.05) continue;
    kept.push(coordinate(p));
    if (kept.length < 3) continue;
    const a = project(kept[kept.length - 3]!);
    const b = project(kept[kept.length - 2]!);
    const c = project(p);
    const size = xyDistance(a, c);
    if (size > MAX_STEP_M || size < 1) continue;
    const f = ((b.x - a.x) * (c.x - a.x) + (b.y - a.y) * (c.y - a.y)) / size ** 2;
    if (f >= 0 && f <= 1 && xyDistance(b, { x: a.x + f * (c.x - a.x), y: a.y + f * (c.y - a.y) }) <= 0.5) {
      kept.splice(kept.length - 2, 1);
    }
  }
  return kept;
}

function singleCircuit(path: Line): RouteCoordinate[] {
  if (path.length < MIN_LOOP_M || distanceMeters(path.points[0]!, path.points[path.points.length - 1]!) > CLOSE_M) {
    throw new Error('Full loop needs a closed circuit. Choose a track that returns to its start.');
  }
  const project = projection(path.points[0]!);
  // Use the departing tangent: a source may contain more than one circuit.
  const startGate = gateAt(path, 0, project, false);
  const boundaries = [0];
  for (let i = 1; i < path.points.length; i++) {
    const f = crossing(project(path.points[i - 1]!), project(path.points[i]!), startGate, CLOSE_M);
    if (f === null) continue;
    const s = path.distances[i - 1]! + f * (path.distances[i]! - path.distances[i - 1]!);
    if (s - boundaries[boundaries.length - 1]! >= MIN_LOOP_M) boundaries.push(s);
  }
  if (path.length - boundaries[boundaries.length - 1]! > CLOSE_M) boundaries.push(path.length);
  else boundaries[boundaries.length - 1] = path.length;
  if (boundaries.length < 2 || boundaries.length > 33) throw new Error('Choose one clearly recorded circuit for this loop.');
  const first = line(sliceLine(path, 0, boundaries[1]!));
  for (let i = 2; i < boundaries.length; i++) {
    const next = line(sliceLine(path, boundaries[i - 1]!, boundaries[i]!));
    if (Math.abs(next.length - first.length) > Math.max(15, first.length * 0.03)) {
      throw new Error('These laps do not describe the same circuit. Choose a track with one complete loop.');
    }
    const samples = Math.ceil(first.length / 10);
    for (let sample = 0; sample <= samples; sample++) {
      if (distanceMeters(positionAt(first, sample / samples * first.length), positionAt(next, sample / samples * next.length)) > CLOSE_M) {
        throw new Error('These laps do not describe the same circuit. Choose a track with one complete loop.');
      }
    }
  }
  const result = first.points.map(coordinate);
  if (distanceMeters(result[0]!, result[result.length - 1]!) > 0.05) result.push(coordinate(result[0]!));
  else result[result.length - 1] = coordinate(result[0]!);
  return result;
}

interface IndexedLine {
  path: Line;
  xy: XY[];
  project: (p: RouteCoordinate) => XY;
  cells: Map<string, number[]>;
  loop: boolean;
}
function indexLine(points: readonly RouteCoordinate[], loop: boolean): IndexedLine {
  const path = line(points);
  const project = projection(points[0]!);
  const xy = points.map(project);
  const cells = new Map<string, number[]>();
  for (let i = 0; i < xy.length - 1; i++) {
    const a = xy[i]!; const b = xy[i + 1]!;
    for (let x = Math.floor(Math.min(a.x, b.x) / GRID_M); x <= Math.floor(Math.max(a.x, b.x) / GRID_M); x++) {
      for (let y = Math.floor(Math.min(a.y, b.y) / GRID_M); y <= Math.floor(Math.max(a.y, b.y) / GRID_M); y++) {
        const key = `${x}:${y}`;
        const bucket = cells.get(key) ?? [];
        bucket.push(i); cells.set(key, bucket);
      }
    }
  }
  return { path, xy, project, cells, loop };
}
function separation(index: IndexedLine, a: number, b: number): number {
  const distance = Math.abs(a - b);
  return index.loop ? Math.min(distance, index.path.length - distance) : distance;
}
function locate(index: IndexedLine, point: XY, width: number): { progress: number; ambiguous: boolean } | null {
  const candidates = new Set<number>();
  const span = Math.ceil(width / GRID_M);
  const cx = Math.floor(point.x / GRID_M); const cy = Math.floor(point.y / GRID_M);
  for (let x = cx - span; x <= cx + span; x++) for (let y = cy - span; y <= cy + span; y++) {
    for (const i of index.cells.get(`${x}:${y}`) ?? []) candidates.add(i);
  }
  const nearby: { distance: number; progress: number }[] = [];
  for (const i of candidates) {
    const a = index.xy[i]!; const b = index.xy[i + 1]!;
    const dx = b.x - a.x; const dy = b.y - a.y;
    const size = dx * dx + dy * dy;
    const f = size > 0 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / size)) : 0;
    const distance = xyDistance(point, { x: a.x + f * dx, y: a.y + f * dy });
    if (distance <= width) nearby.push({ distance, progress: index.path.distances[i]! + f * (index.path.distances[i + 1]! - index.path.distances[i]!) });
  }
  if (!nearby.length) return null;
  nearby.sort((a, b) => a.distance - b.distance);
  const best = nearby[0]!;
  return { progress: best.progress, ambiguous: nearby.some((other) => separation(index, best.progress, other.progress) > 40) };
}

function validateGeometry(course: RouteCourseGeometry): IndexedLine {
  const points = course.points;
  if ((course.kind !== 'section' && course.kind !== 'loop') || points.length < 2 || points.length > MAX_COURSE_POINTS
    || points.some((p) => !validCoordinate(p))) throw new Error('Choose a shorter, clearly recorded route.');
  // Reject long edges before indexing: even a two-point corrupt route must
  // not allocate cells across a continent.
  if (points.some((p, i) => i > 0 && distanceMeters(points[i - 1]!, p) > MAX_STEP_M + 0.1)) {
    throw new Error('The route has a GPS gap. Choose a continuously recorded section.');
  }
  const index = indexLine(points, course.kind === 'loop');
  if (index.path.length < (course.kind === 'loop' ? MIN_LOOP_M : MIN_SECTION_M) || index.path.length > MAX_COURSE_M
    || !Number.isFinite(course.distance_m) || Math.abs(index.path.length - course.distance_m) > 2) {
    throw new Error('Choose a section of at least 50 m, or a loop of at least 150 m, up to 100 km.');
  }
  if (course.kind === 'loop' && distanceMeters(points[0]!, points[points.length - 1]!) > 0.1) {
    throw new Error('The loop must return to its start line.');
  }
  // A crossing or nearby parallel return could be matched to two different
  // parts of this course. Do not assign a record when GPS cannot tell them apart.
  const samples = Math.ceil(index.path.length / 10);
  for (let i = 0; i <= samples; i++) {
    const found = locate(index, index.project(positionAt(index.path, index.path.length * i / samples)), CORRIDOR_M * 2);
    if (found?.ambiguous) throw new Error('This route crosses or closely overlaps itself. Choose a simpler section or a single clear loop.');
  }
  return index;
}

export function buildRouteCourse(route: EncodedRoute, selection: RouteCourseSelection): RouteCourseGeometry {
  const tracks = checkedTracks(route);
  if (!Number.isInteger(selection.track_index) || selection.track_index < 0 || !tracks[selection.track_index]
    || !Number.isFinite(selection.start_m) || selection.start_m < 0
    || (selection.kind !== 'section' && selection.kind !== 'loop')
    || (selection.reverse !== undefined && typeof selection.reverse !== 'boolean')) {
    throw new Error('Choose a start on one recorded track.');
  }
  const track = tracks[selection.track_index]!;
  const path = line(track);
  const end = selection.kind === 'section' ? selection.end_m : path.length;
  if (selection.start_m > path.length || end === undefined || !Number.isFinite(end) || end > path.length
    || (selection.kind === 'section' && end <= selection.start_m)) {
    throw new Error('Choose a finish after the start on the same recorded track.');
  }
  const from = selection.kind === 'loop' ? 0 : selection.start_m;
  for (let i = 1; i < track.length; i++) {
    if (path.distances[i]! < from || path.distances[i - 1]! > end) continue;
    const step = path.distances[i]! - path.distances[i - 1]!;
    const dt = track[i]!.t - track[i - 1]!.t;
    if (step > MAX_STEP_M || (step > 1 && (dt <= 0 || dt > MAX_STEP_MS || step / (dt / 1000) > MAX_SPEED_MPS))) {
      throw new Error('The selection contains a GPS gap or jump. Choose a continuously recorded section.');
    }
  }
  let points: RouteCoordinate[];
  let length: number;
  if (selection.kind === 'loop') {
    const circuit = line(compact(singleCircuit(path)));
    const start = selection.start_m % circuit.length;
    points = [...sliceLine(circuit, start, circuit.length), ...sliceLine(circuit, 0, start).slice(1)];
    length = circuit.length;
  } else {
    points = compact(sliceLine(path, selection.start_m, end));
    length = routeLengthMeters(points);
  }
  if (selection.reverse) points.reverse();
  const result: RouteCourseGeometry = { kind: selection.kind, points, distance_m: length };
  validateGeometry(result);
  return result;
}

interface ActiveAttempt { start: number; progress: number }
function advance(index: IndexedLine, active: ActiveAttempt, a: XY, b: XY, from: number, to: number, step: number): boolean {
  const length = index.path.length;
  const count = Math.max(1, Math.ceil(step * (to - from) / 5));
  let previousProgress = active.progress;
  for (let sample = 0; sample <= count; sample++) {
    const f = from + (to - from) * sample / count;
    const found = locate(index, { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }, CORRIDOR_M);
    if (!found || found.ambiguous) return false;
    let progress = found.progress;
    if (index.loop) {
      if (active.progress < MAX_STEP_M && progress > length - CORRIDOR_M * 2) progress -= length;
      else if (active.progress > length - MAX_STEP_M - CORRIDOR_M * 2 && progress < CORRIDOR_M * 2) progress += length;
    }
    const movement = sample === 0 ? CORRIDOR_M : step * (to - from) / count;
    if (progress < active.progress - BACKTRACK_M || progress - previousProgress > movement + CORRIDOR_M * 2) return false;
    active.progress = Math.max(active.progress, progress);
    previousProgress = progress;
  }
  return true;
}

/** Pure geometry/timing only. The caller must separately establish that route
 * times came from a real clock: EncodedRoute also supports synthesized times.
 * Every attempt stays in one track; an encoded break has no reason attached,
 * so it cannot safely be treated as a stationary pause. Dense stationary fixes
 * are allowed and their elapsed wall-clock time remains in the result. */
export function matchRouteCourse(course: RouteCourseGeometry, route: EncodedRoute): RouteCourseAttempt[] {
  let index: IndexedLine;
  let tracks: RoutePoint[][];
  let startGate: Gate;
  let finishGate: Gate;
  try {
    index = validateGeometry(course); tracks = checkedTracks(route);
    startGate = gateAt(index.path, 0, index.project, index.loop);
    finishGate = index.loop ? startGate : gateAt(index.path, index.path.length, index.project, false);
  } catch { return []; }
  const length = index.path.length;
  const attempts: RouteCourseAttempt[] = [];
  let lastStart = -Infinity;
  for (const track of tracks) {
    let active: ActiveAttempt | null = null;
    for (let i = 1; i < track.length; i++) {
      const before = track[i - 1]!; const after = track[i]!;
      const dt = after.t - before.t;
      const step = distanceMeters(before, after);
      if (dt <= 0 || dt > MAX_STEP_MS || step > MAX_STEP_M || step / (dt / 1000) > MAX_SPEED_MPS) { active = null; continue; }
      const a = index.project(before); const b = index.project(after);
      const startFraction = crossing(a, b, startGate);
      let from = 0;
      if (!active && startFraction !== null) {
        const start = before.t + dt * startFraction;
        if (start > lastStart + 1) { active = { start, progress: 0 }; from = startFraction; lastStart = start; }
      }
      if (!active) continue;
      const finishFraction: number | null = active.progress >= length - MAX_STEP_M - CORRIDOR_M * 2 ? crossing(a, b, finishGate) : null;
      const to: number = finishFraction !== null && finishFraction >= from ? finishFraction : 1;
      if (!advance(index, active, a, b, from, to, step)) { active = null; continue; }
      if (finishFraction !== null && active.progress >= length - CORRIDOR_M && to === finishFraction) {
        const start_ms = Math.round(active.start);
        const end_ms = Math.round(before.t + dt * finishFraction);
        if (end_ms > start_ms) attempts.push({ start_ms, end_ms, elapsed_ms: end_ms - start_ms, ordinal: attempts.length + 1 });
        // The shared crossing also starts the next lap. Validate the remaining
        // fraction of this same sample pair so a line between fixes cannot
        // hide a missing piece of the next circuit.
        active = index.loop ? { start: before.t + dt * finishFraction, progress: 0 } : null;
        if (active) {
          lastStart = active.start;
          if (to < 1 && !advance(index, active, a, b, to, 1, step)) active = null;
        }
      }
    }
  }
  return attempts;
}
