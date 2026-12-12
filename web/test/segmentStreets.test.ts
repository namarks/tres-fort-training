import { afterEach, describe, expect, it, vi } from 'vitest';
import { routeLengthMeters, type RouteCourseGeometry } from '../../src/routeRecords';
import type { RouteSuggestion } from '../src/routeSuggestions';
import { streetPreview, withStreetPreviews, type Street } from '../src/segmentStreets';

const line = (lat: number) => [{ lat, lon: -122.464 }, { lat, lon: -122.456 }];
const road = (name: string, lat: number): Street => ({ name, area: 'Park', points: line(lat) });
const points = line(37.77);
const course: RouteCourseGeometry = { kind: 'section', points, distance_m: routeLengthMeters(points) };
const item: RouteSuggestion = {
  activity_id: 'private', evidence_hash: 'private-digest', course,
  sport: 'run', activity_count: 3, best_ms: 240000,
  selection: { kind: 'section', track_index: 0, start_m: 25, end_m: 25 + course.distance_m },
};
afterEach(() => vi.unstubAllGlobals());

describe('finding a name on the local street map', () => {
  it('retains the sides of a wide preview and streets crossing the frame without an endpoint inside', () => {
    const vertical = (lon: number) => [{ lat: 37.75, lon }, { lat: 37.76, lon }];
    const path = vertical(-122.426);
    const streets = [-122.45, -122.426, -122.402].map((lon, n) => ({
      name: `Road ${n}`, area: 'Park', points: vertical(lon),
    }));
    streets.push({ name: 'Crossing', area: 'Park', points: [{ lat: 37.755, lon: -122.48 }, { lat: 37.755, lon: -122.37 }] });
    expect(streetPreview({ kind: 'section', points: path, distance_m: routeLengthMeters(path) }, streets)?.streets)
      .toEqual(streets);
  });

  it('matches a road in either direction despite a crossing, with a neighborhood for context', () => {
    const streets = [road('Lake Dr', 37.77005), {
      name: 'Cross St', area: 'Park', points: [{ lat: 37.768, lon: -122.46 }, { lat: 37.772, lon: -122.46 }],
    }];
    expect(streetPreview(course, streets)?.label).toEqual({ title: 'Lake Dr', context: 'Park' });
    expect(streetPreview({ ...course, points: [...points].reverse() }, streets)?.label?.title).toBe('Lake Dr');
  });

  it('uses the area if two parallel roads are equally close, or a road is too far away', () => {
    expect(streetPreview(course, [road('North', 37.7701), road('South', 37.7699)])?.label?.title).toBe('Park');
    expect(streetPreview(course, [road('North', 37.771)])?.label?.title).toBe('Park');
    expect(streetPreview(course, [road('Far', 37.774)])).toBeUndefined();
  });

  it('loads one fixed first-party layer with no location, cookie, or activity parameters', async () => {
    const get = vi.fn(async () => Response.json({
      names: ['Lake Dr'], areas: ['Park'], lines: [[0, 0, 7000, 5600, 7000, 6400]],
    }));
    vi.stubGlobal('fetch', get);
    const results = await withStreetPreviews([item, item]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/assets/sf-streets-v1.json', { signal: expect.any(AbortSignal), credentials: 'omit' });
    expect(results.map(r => r.preview?.label?.title)).toEqual(['Lake Dr', 'Lake Dr']);
    expect(results[0]?.course).toBe(item.course);
  });

  it('leaves out-of-area, missing and malformed maps reviewable without invented names', async () => {
    const get = vi.fn().mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(Response.json({})).mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', get);
    const other = { ...item, course: { ...course, points: line(38) } };
    expect(await withStreetPreviews([other])).toEqual([other]);
    expect(get).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) expect(await withStreetPreviews([item])).toEqual([item]);
  });
});
