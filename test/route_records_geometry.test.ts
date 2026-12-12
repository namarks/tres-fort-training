import { describe, expect, it } from 'vitest';
import { encodeRoute, type RoutePoint } from '../src/activityRoute';
import {
  buildRouteCourse, distanceMeters, matchRouteCourse, pointAlong, routeLengthMeters,
  type RouteCoordinate, type RouteCourseGeometry,
} from '../src/routeRecords';

const T0 = Date.parse('2026-12-12T16:00:00Z');
const EARTH = 6_371_008.8;
const center = { lat: 37.77, lon: -122.47 };
const xy = (x: number, y: number): RouteCoordinate => ({
  lat: center.lat + y / EARTH * 180 / Math.PI,
  lon: center.lon + x / (EARTH * Math.cos(center.lat * Math.PI / 180)) * 180 / Math.PI,
});
const timed = (points: readonly RouteCoordinate[], seconds = 2, start = T0): RoutePoint[] =>
  points.map((p, i) => ({ ...p, t: start + Math.round(i * seconds * 1000), alt: null }));
const encoded = (points: readonly RouteCoordinate[], seconds = 2) => encodeRoute([timed(points, seconds)])!;
const straight = (from = -30, to = 330, every = 5, offset = 0) =>
  Array.from({ length: Math.round((to - from) / every) + 1 }, (_, i) => xy(from + i * every, offset));
const circle = (laps = 1, count = 180, radius = 150, reverse = false) =>
  Array.from({ length: laps * count + 1 }, (_, i) => {
    const theta = i / count * Math.PI * 2 * (reverse ? -1 : 1);
    return xy(radius * Math.cos(theta), radius * Math.sin(theta));
  });
const section = (): RouteCourseGeometry => buildRouteCourse(encoded(straight()), {
  kind: 'section', track_index: 0, start_m: 30, end_m: 330,
});
const loop = (start = 0) => buildRouteCourse(encoded(circle()), {
  kind: 'loop', track_index: 0, start_m: start,
});

describe('route course creation', () => {
  it('selects only the requested section, and reverses its direction explicitly', () => {
    const course = section();
    expect(course.distance_m).toBeCloseTo(300, 1);
    expect(distanceMeters(course.points[0]!, xy(0, 0))).toBeLessThan(0.1);
    expect(distanceMeters(course.points.at(-1)!, xy(300, 0))).toBeLessThan(0.1);
    const backwards = buildRouteCourse(encoded(straight()), { kind: 'section', track_index: 0, start_m: 30, end_m: 330, reverse: true });
    expect(backwards.points).toEqual([...course.points].reverse());
  });

  it('gives a full loop a shared line whose relocation keeps exactly the same distance', () => {
    const first = loop(); const moved = loop(237);
    expect(moved.distance_m).toBe(first.distance_m);
    expect(moved.points[0]).toEqual(moved.points.at(-1));
    expect(distanceMeters(first.points[0]!, moved.points[0]!)).toBeGreaterThan(200);
    expect(routeLengthMeters(moved.points)).toBeCloseTo(moved.distance_m, 4);
    expect(distanceMeters(pointAlong(first.points, 237), moved.points[0]!)).toBeLessThan(0.01);
  });

  it('reduces repeated laps to one circuit and rejects distinct laps', () => {
    const repeated = buildRouteCourse(encoded(circle(3)), { kind: 'loop', track_index: 0, start_m: 300 });
    expect(repeated.distance_m).toBeCloseTo(loop(300).distance_m, 3);
    const larger = circle(1, 180, 190).map((p) => ({ ...p, lon: p.lon - (xy(40, 0).lon - center.lon) }));
    const changed = [...circle(), ...larger.slice(1)];
    expect(() => buildRouteCourse(encoded(changed), { kind: 'loop', track_index: 0, start_m: 0 })).toThrow(/same circuit/);
  });

  it('does not pretend an open track or overlapping out-and-back is a loop', () => {
    expect(() => buildRouteCourse(encoded(straight()), { kind: 'loop', track_index: 0, start_m: 0 })).toThrow(/closed circuit/);
    const out = straight(0, 300);
    const back = [...out, ...[...out].reverse().slice(1)];
    expect(() => buildRouteCourse(encoded(back), { kind: 'loop', track_index: 0, start_m: 0 })).toThrow(/overlap|turns back/);
  });

  it('never bridges tracks or GPS gaps, or accepts out-of-range selection distances', () => {
    const split = encodeRoute([timed(straight(0, 100)), timed(straight(200, 300), 2, T0 + 100_000)])!;
    expect(() => buildRouteCourse(split, { kind: 'section', track_index: 0, start_m: 0, end_m: 200 })).toThrow(/same recorded track/);
    expect(() => buildRouteCourse(encoded([xy(0, 0), xy(300, 0)]), { kind: 'section', track_index: 0, start_m: 0, end_m: 299 })).toThrow(/GPS gap/);
    expect(() => buildRouteCourse(encoded(straight()), { kind: 'section', track_index: -1, start_m: 0, end_m: 100 })).toThrow(/recorded track/);
    expect(() => buildRouteCourse(encoded(straight()), { kind: 'section', track_index: 0, start_m: 100, end_m: 50 })).toThrow(/after the start/);
  });

  it('rejects a nearby parallel return that GPS cannot distinguish', () => {
    const hairpin = [...straight(0, 300), xy(300, 5), xy(300, 10), xy(300, 15), ...straight(0, 295, 5, 15).reverse()];
    const route = encoded(hairpin);
    expect(() => buildRouteCourse(route, { kind: 'section', track_index: 0, start_m: 0, end_m: 600 })).toThrow(/closely overlaps/);
  });
});

describe('ordered route matching and elapsed clocks', () => {
  it('interpolates the start and finish between adjacent real timestamps', () => {
    const attempts = matchRouteCourse(section(), encoded(straight(-27, 333, 5), 1));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.start_ms - T0).toBeCloseTo(5400, -2);
    expect(attempts[0]!.elapsed_ms).toBeCloseTo(60_000, -2);
    expect(attempts[0]!.elapsed_ms).toBe(attempts[0]!.end_ms - attempts[0]!.start_ms);
  });

  it('tolerates small GPS noise while requiring the entire route in the correct direction', () => {
    const noisy = straight().map((p, i) => ({ ...p, lat: p.lat + (i % 2 ? 2 : -2) / EARTH * 180 / Math.PI }));
    expect(matchRouteCourse(section(), encoded(noisy))).toHaveLength(1);
    expect(matchRouteCourse(section(), encoded([...straight()].reverse()))).toEqual([]);
    expect(matchRouteCourse(section(), encoded(straight(-30, 330, 5, 35)))).toEqual([]);
    const detour = straight().map((p, i) => i > 20 && i < 45 ? { ...p, lat: p.lat + 40 / EARTH * 180 / Math.PI } : p);
    expect(matchRouteCourse(section(), encoded(detour))).toEqual([]);
  });

  it('rejects a shortcut that reaches the correct finish without following the bend', () => {
    const corner = [...straight(-30, 150), ...Array.from({ length: 36 }, (_, i) => xy(150, (i + 1) * 5))];
    const course = buildRouteCourse(encoded(corner), { kind: 'section', track_index: 0, start_m: 30, end_m: 330 });
    const shortcut = [...straight(-30, 0), ...Array.from({ length: 60 }, (_, i) => xy((i + 1) * 2.5, (i + 1) * 2.5)), xy(150, 155)];
    expect(matchRouteCourse(course, encoded(shortcut))).toEqual([]);
    expect(matchRouteCourse(course, encoded(corner))).toHaveLength(1);
  });

  it('includes a stop in elapsed time when dense stationary samples establish continuity', () => {
    const route = straight();
    const stopped = [...route.slice(0, 30), ...Array.from({ length: 45 }, () => route[29]!), ...route.slice(30)];
    const normal = matchRouteCourse(section(), encoded(route))[0]!;
    const paused = matchRouteCourse(section(), encoded(stopped))[0]!;
    expect(paused.elapsed_ms - normal.elapsed_ms).toBe(90_000);
  });

  it('excludes sparse clocks, jumps, missing tracks and non-increasing times', () => {
    const course = section();
    expect(matchRouteCourse(course, encoded(straight(), 20))).toEqual([]);
    const missing = [...straight().slice(0, 20), ...straight().slice(40)];
    expect(matchRouteCourse(course, encoded(missing))).toEqual([]);
    const samples = timed(straight());
    expect(matchRouteCourse(course, encodeRoute([samples.slice(0, 30), samples.slice(30)])!)).toEqual([]);
    samples[30]!.t = samples[29]!.t;
    expect(matchRouteCourse(course, encodeRoute([samples])!)).toEqual([]);
  });

  it('counts each complete circuit at the shared line and rejects the reverse direction', () => {
    const course = loop();
    const attempts = matchRouteCourse(course, encoded(circle(3)));
    expect(attempts.map((attempt) => attempt.ordinal)).toEqual([1, 2, 3]);
    for (const attempt of attempts) expect(attempt.elapsed_ms).toBeCloseTo(360_000, -2);
    expect(attempts[0]!.end_ms).toBe(attempts[1]!.start_ms);
    expect(matchRouteCourse(course, encoded(circle(3, 180, 150, true)))).toEqual([]);
    const reverse = buildRouteCourse(encoded(circle()), { kind: 'loop', track_index: 0, start_m: 0, reverse: true });
    expect(matchRouteCourse(reverse, encoded(circle(3, 180, 150, true)))).toHaveLength(3);
  });

  it('counts two complete laps from a three-lap recording when the line moves a quarter lap', () => {
    const recording = encoded(circle(3));
    const course = buildRouteCourse(recording, { kind: 'loop', track_index: 0, start_m: routeLengthMeters(circle()) / 4 });
    const attempts = matchRouteCourse(course, recording);
    expect(attempts).toHaveLength(2);
    attempts.forEach((attempt) => expect(attempt.elapsed_ms).toBeCloseTo(360_000, -2));
    const slower = matchRouteCourse(course, encoded(circle(3), 3));
    expect(slower).toHaveLength(2);
    slower.forEach((attempt) => expect(attempt.elapsed_ms).toBeCloseTo(540_000, -2));
  });

  it('keeps sub-sample shared-line crossings continuous between laps', () => {
    const course = loop(143.5);
    const attempts = matchRouteCourse(course, encoded(circle(4, 73), 4));
    expect(attempts).toHaveLength(3);
    attempts.forEach((attempt) => expect(attempt.elapsed_ms).toBeCloseTo(292_000, -2));
    expect(attempts[0]!.end_ms).toBe(attempts[1]!.start_ms);
  });

  it('rejects corrupt or unbounded geometry without attempting a match', () => {
    expect(matchRouteCourse({ kind: 'section', points: [xy(0, 0), { lat: 0, lon: 0 }], distance_m: 300 }, encoded(straight()))).toEqual([]);
    expect(matchRouteCourse(section(), { ...encoded(straight()), dt: [-1] })).toEqual([]);
  });

  it('matches overlapping courses independently against the same activity', () => {
    const route = encoded(straight());
    const a = buildRouteCourse(route, { kind: 'section', track_index: 0, start_m: 30, end_m: 230 });
    const b = buildRouteCourse(route, { kind: 'section', track_index: 0, start_m: 130, end_m: 330 });
    const first = matchRouteCourse(a, route)[0]!; const second = matchRouteCourse(b, route)[0]!;
    expect(first.elapsed_ms).toBeCloseTo(80_000, -2);
    expect(second.elapsed_ms).toBeCloseTo(80_000, -2);
    expect(first.start_ms).toBeLessThan(second.start_ms);
    expect(first.end_ms).toBeGreaterThan(second.start_ms);
  });
});
