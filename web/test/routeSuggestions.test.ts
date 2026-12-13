import { describe, expect, it, vi } from 'vitest';
import { encodeRoute } from '../../src/activityRoute';
import { buildRouteCourse, matchRouteCourse, type RouteCoordinate } from '../../src/routeRecords';
import { detectRouteSuggestions } from '../src/detectRouteSuggestions';
import { withStreetPreviews } from '../src/segmentStreets';
import type { RouteEvidence, SavedRoute } from '../src/routeRecordsApi';

// Local metres around a fictional course, sampled roughly every five metres.
const xy = (x: number, y: number) => ({ lat: 37 + y / 111195, lon: -122 + x / (111195 * Math.cos(37 * Math.PI / 180)) });
const line = (length = 1200, y: number | ((x: number) => number) = 0) =>
  Array.from({ length: length / 5 + 1 }, (_, i) => xy(i * 5, typeof y === 'function' ? y(i * 5) : y));
const laps = (phase: number) => Array.from({ length: 3 * 180 + 1 }, (_, i) => {
  const theta = phase + i * Math.PI / 90;
  const r = 150 + Math.sin(theta * 5 + phase);
  return xy(r * Math.cos(theta), r * Math.sin(theta));
});

function activity(day: number, tracks: RouteCoordinate[][], stepMs = 2000, sport: 'run' | 'ride' = 'run'): RouteEvidence {
  let t = Date.UTC(2026, 0, day);
  return {
    activity_id: `activity-${day}`, evidence_hash: `hash-${day}`, source: 'recording', timing: 'recorded', sport,
    route: encodeRoute(tracks.map(track => track.map(p => {
      t += stepMs;
      return { ...p, t, alt: null };
    })))!,
  };
}

// Compare the preview with what the editor can reconstruct and the records
// matcher can time, independently of how candidates are proposed and ranked.
function checkPreview(result: ReturnType<typeof detectRouteSuggestions>[number], supporting: RouteEvidence[]) {
  const source = supporting.find(item => item.activity_id === result.activity_id)!;
  expect(result.evidence_hash).toBe(source.evidence_hash);
  expect(result.sport).toBe(source.sport);
  expect(buildRouteCourse(source.route, result.selection)).toEqual(result.course);
  const attempts = supporting.map(item => matchRouteCourse(result.course, item.route));
  expect(attempts.every(matches => matches.length > 0)).toBe(true);
  expect(result.activity_count).toBe(supporting.length);
  expect(result.best_ms).toBe(Math.min(...attempts.flat().map(attempt => attempt.elapsed_ms)));
}

describe('suggestions from repeated routes', () => {
  it('fills spare places with short named bike trails only after a confident local match', async () => {
    // A fictional track in a band covered by both street and trail layers.
    const paths = [line(550), line(1200, 500)].map(points => points.map(p => ({ ...p, lat: p.lat + 0.18 })));
    const rides = [1, 2, 3].map(day => activity(day, paths, 1000, 'ride'));
    const items = detectRouteSuggestions(rides, [], { includeShortRides: true });
    expect(items.map(item => item.selection.track_index)).toEqual([1, 0]);
    expect(items[1]!.course.distance_m).toBeGreaterThanOrEqual(300);
    expect(items[1]!.course.distance_m).toBeLessThan(750);
    checkPreview(items[1]!, rides);
    const layer = { names: ['Creek Trail'], areas: ['Santa Clara County'], lines: [[0, 0, 118000, 200000, 118000, 200620]] };
    const get = vi.fn(async (path: string) => path.includes('usgs') ? Response.json(layer) : new Response('', { status: 404 }));
    vi.stubGlobal('fetch', get);
    try {
      expect((await withStreetPreviews(items))[1]?.preview).toMatchObject({ trail: true, label: { title: 'Creek Trail' } });
      const roads = Array.from({ length: 5 }, (_, i) =>
        line(680, 500 * (i + 1)).map(p => ({ ...p, lat: p.lat + 0.18 })));
      const mixed = [1, 2, 3].map(day => activity(day, [paths[0]!, ...roads], 1000, 'ride'));
      const candidates = detectRouteSuggestions(mixed, [], { includeShortRides: true });
      const kept = await withStreetPreviews(candidates);
      expect(kept).toHaveLength(1);
      expect(kept[0]!.preview?.label?.title).toBe('Creek Trail');
      expect(await withStreetPreviews(Array(7).fill(items[1]))).toHaveLength(5);
      get.mockImplementation(async path => path.includes('06085') ? Response.json(layer) : new Response('', { status: 404 }));
      expect(await withStreetPreviews(items)).toEqual([items[0]]);
      get.mockRejectedValue(new Error('offline'));
      expect(await withStreetPreviews(items)).toEqual([items[0]]);
    } finally { vi.unstubAllGlobals(); }
  });

  it('finds a shared interior stretch on a later track despite different approaches and exits', () => {
    const runs = [-1, 0, 1].map((side, i) => {
      const track = Array.from({ length: 321 }, (_, j) => {
        const x = j * 5 - 200;
        return xy(x, side * (2 + Math.max(0, -x, x - 1200)));
      });
      return activity(i + 1, [line(150, 500), track], 1500 + i * 500);
    });
    const [suggestion] = detectRouteSuggestions(runs);
    expect(suggestion!.selection).toMatchObject({ kind: 'section', track_index: 1 });
    expect(suggestion!.course.distance_m).toBeGreaterThanOrEqual(300);
    checkPreview(suggestion!, runs);
  });

  it('requires three distinct activities even when one trace contains many laps or arrives twice', () => {
    const first = activity(1, [laps(0)]);
    expect(detectRouteSuggestions([first, { ...first }, activity(2, [laps(1)]), activity(3, [line()])])).toEqual([]);
  });

  it('ranks equally long stretches by repeat visits, independent of when the first trace appeared', () => {
    const occasional = [1, 2, 3].map(day => activity(day, [line(1200, 500)]));
    const common = [4, 5, 6, 7, 8].map(day => activity(day, [line()]));
    const results = detectRouteSuggestions([...occasional, ...common]);
    checkPreview(results[0]!, common);
    checkPreview(results.find(item => item.activity_count === 3)!, occasional);
  });

  it('prefers ten verified visits on a shared stretch over a longer version with just three', () => {
    const direct = [1, 2, 3].map(day => activity(day, [line()]));
    // The other seven approach on a parallel path, then join at 225 m.
    const merge = line(1200, x => Math.max(0, Math.min(12.5, (225 - x) / 5)));
    const runs = [...direct, ...[4, 5, 6, 7, 8, 9, 10].map(day => activity(day, [merge]))];
    const [best] = detectRouteSuggestions(runs);
    expect(best?.activity_count).toBe(10);
    checkPreview(best!, runs);
  });

  it('does not let a short saved section hide a full loop', () => {
    const runs = [1, 2, 3].map(day => activity(day, [laps(0)]));
    const section = buildRouteCourse(runs[0]!.route, { kind: 'section', track_index: 0, start_m: 50, end_m: 175 });
    const saved: SavedRoute = { ...section, id: 'saved', sport: 'run', name: 'Short', owner_id: 'me', is_owner: true, created_at: 1 };
    expect(detectRouteSuggestions(runs, [saved]).map(item => item.course.kind)).toEqual(['loop']);
  });

  it('leaves room for distinct suggestions even when many windows cover a saved course', () => {
    const common = Array.from({ length: 10 }, (_, i) => activity(i + 1, [line(10_000)]));
    const others = [11, 12, 13, 14, 15].map(day => activity(day, [line(1200, 1000)]));
    const section = buildRouteCourse(common[0]!.route, { kind: 'section', track_index: 0, start_m: 75, end_m: 9900 });
    const saved: SavedRoute = { ...section, id: 'saved', sport: 'run', name: 'Long', owner_id: 'me', is_owner: true, created_at: 1 };
    const [best] = detectRouteSuggestions([...common, ...others], [saved]);
    checkPreview(best!, others);
  });

  it('finds the common stretch inside long noisy tracks before exhausting the search budget', () => {
    const runs = [0, -1, 1].map((side, i) => activity(i + 1, [line(10_000, x => {
      // The noisy sections look similar in a coarse grid but only the middle
      // 1.2 km stays consistently close enough for the records matcher.
      const noise = Math.min(1, Math.max(0, 4500 - x, x - 5700) / 100);
      return side * (2 + noise * 18 * Math.sin(x / 80));
    })]));
    const [common] = detectRouteSuggestions(runs);
    expect(common?.activity_count).toBe(3);
    checkPreview(common!, runs);
  });

  it('proposes one circuit with a shared line and counts activities across different starting points', () => {
    const runs = [0, 1, 2].map(i => activity(i + 1, [laps(i)], 1500 + i * 250));
    const suggestions = detectRouteSuggestions([...runs, activity(4, [laps(0).reverse()], 1000)]);
    const loops = suggestions.filter(item => item.course.kind === 'loop');
    expect(loops).toHaveLength(1);
    expect(loops[0]!.course.points[0]).toEqual(loops[0]!.course.points.at(-1));
    expect(loops[0]!.course.distance_m).toBeCloseTo(2 * Math.PI * 150, -1);
    checkPreview(loops[0]!, runs);
  });

  it('does not combine opposite directions, nearby paths, other sports or display-only times', () => {
    const runs = [activity(1, [line()]), activity(2, [line()])];
    expect(detectRouteSuggestions([
      ...runs, activity(3, [line().reverse()]), activity(4, [line(1200, 35)]),
      activity(5, [line()], 1000, 'ride'), { ...activity(6, [line()]), timing: 'unavailable' },
    ])).toEqual([]);
  });

  it('rejects three different paths between the same start and finish', () => {
    const tracks = [-1, 0, 1].map((side, i) => activity(i + 1, [
      Array.from({ length: 241 }, (_, j) => xy(j * 5, side * 100 * Math.sin(j * Math.PI / 240))),
    ]));
    expect(detectRouteSuggestions(tracks)).toEqual([]);
  });

  it('never joins short fragments across a pause, GPS jump or sparse clock', () => {
    const points = line(500);
    const runs = [activity(1, [points]), activity(2, [points])];
    const paused = activity(3, [points.slice(0, 50), points.slice(50)]);
    const jumped = activity(4, [[...points.slice(0, 40), ...points.slice(60)]]);
    const sparse = activity(5, [points], 20_000);
    expect(detectRouteSuggestions([...runs, paused, jumped, sparse])).toEqual([]);
  });

  it('keeps run and ride previews separate and suppresses a saved course only for its sport', () => {
    const runs = [1, 2, 3].map(day => activity(day, [line()]));
    const rides = [4, 5, 6].map(day => activity(day, [line()], 750, 'ride'));
    const history = [...runs, ...rides];
    const suggestions = detectRouteSuggestions(history);
    const run = suggestions.find(item => item.sport === 'run')!;
    checkPreview(run, runs);
    checkPreview(suggestions.find(item => item.sport === 'ride')!, rides);
    const saved: SavedRoute = {
      ...run.course, id: 'saved', sport: 'run', name: 'Custom', owner_id: 'me', is_owner: true, created_at: 1,
    };
    const remaining = detectRouteSuggestions(history, [saved]);
    expect(remaining.some(item => item.sport === 'ride')).toBe(true);
    expect(remaining.some(item => item.sport === 'run')).toBe(false);
  });
});
