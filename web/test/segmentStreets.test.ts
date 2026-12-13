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

  it('bounds large map drawings after considering every street for the title', () => {
    const streets = [...Array(12500).fill(road('Farther Rd', 37.773)), road('Lake Dr', 37.77)];
    const preview = streetPreview(course, streets)!;
    expect(preview.label?.title).toBe('Lake Dr');
    expect(preview.streets.reduce((n, s) => n + s.points.length, 0)).toBeLessThanOrEqual(24000);
  });

  it('loads each fixed first-party layer once with no cookie, coordinate or activity parameters', async () => {
    const get = vi.fn(async (url: string) => url !== '/assets/sf-streets-v1.json'
      ? new Response('', { status: 404 }) : Response.json({
      names: ['Lake Dr'], areas: ['Park'], lines: [[0, 0, 7000, 5600, 7000, 6400]],
    }));
    vi.stubGlobal('fetch', get);
    const results = await withStreetPreviews([item, item]);
    const paths = get.mock.calls.map(([path]) => path);
    expect(paths).toContain('/assets/sf-streets-v1.json');
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) {
      expect(path).toMatch(/^\/assets\/(?:sf-streets-v1\.json|(?:tiger-2025-06\d{3}|usgs-trails-v1)\.json\.gz)$/);
      expect(get).toHaveBeenCalledWith(path, { signal: expect.any(AbortSignal), credentials: 'omit' });
    }
    expect(results.map(r => r.preview?.label?.title)).toEqual(['Lake Dr', 'Lake Dr']);
    expect(results[0]?.course).toBe(item.course);
  });

  it('leaves out-of-area, missing and malformed maps reviewable without invented names', async () => {
    const get = vi.fn().mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(Response.json({})).mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', get);
    const other = { ...item, course: { ...course, points: line(47) } };
    expect(await withStreetPreviews([other])).toEqual([other]);
    expect(get).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) expect(await withStreetPreviews([item])).toEqual([item]);
  });

  it('does not transfer a parallel street name to an unnamed trail or guess between two paths', () => {
    const trail: Street = { ...road('Canyon Trail', 37.77), source: 'USGS' };
    expect(streetPreview(course, [trail, road('Lake Dr', 37.7701)])).toMatchObject({
      label: { title: 'Canyon Trail', context: 'Park' }, trail: true,
    });
    expect(streetPreview(course, [trail, road('Lake Dr', 37.77003)])).toMatchObject({
      label: { title: 'Park' }, trail: false,
    });
    expect(streetPreview(course, [{ ...trail, name: '' }, road('Lake Dr', 37.7701)])?.label?.title).toBe('Park');
  });
});
