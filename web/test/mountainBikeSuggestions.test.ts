import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { encodeRoute } from '../../src/activityRoute';
import { pointAlong, routeLengthMeters } from '../../src/routeRecords';
import { detectRouteSuggestions } from '../src/detectRouteSuggestions';
import type { RouteEvidence } from '../src/routeRecordsApi';
import { loadStreets } from '../src/segmentStreetLayers';
import { withStreetPreviews } from '../src/segmentStreets';

afterEach(() => vi.unstubAllGlobals());

it.each([
  { source: 'Metro', name: 'Quid Pro Flow Trail', lat: 45.39189, lon: -122.02943 },
  { source: 'USGS', name: 'Marincello Trail', lat: 37.86059, lon: -122.53497 },
])('detects and names repeated mountain bike rides on $name ($source)', async ({ source, name, lat, lon }) => {
  // Load the real public trail and surrounding roads through the same decoder as the preview.
  vi.stubGlobal('fetch', async (path: string) =>
    new Response(readFileSync(new URL('../public' + path, import.meta.url))));
  const streets = await loadStreets([{ kind: 'section', distance_m: 0, points: [{ lat, lon }] }]);
  const trail = streets.find(s => s.source === source && s.name === name && routeLengthMeters(s.points) > 1000);
  expect(trail).toBeDefined();

  // Three synthetic recordings at 5 m/s with about one metre of GPS drift either way.
  const points = trail!.points;
  const track = Array.from({ length: Math.floor(routeLengthMeters(points) / 5) }, (_, i) => pointAlong(points, i * 5));
  const rides = [-1, 0, 1].map((offset): RouteEvidence => ({
    activity_id: `ride-${offset}`, evidence_hash: `hash-${offset}`, source: 'intervals', timing: 'recorded', sport: 'ride',
    route: encodeRoute([track.map((p, i) => ({
      lat: p.lat + offset * 0.00001, lon: p.lon, t: Date.UTC(2026, 0, 2 + offset) + i * 1000, alt: null,
    }))])!,
  }));

  const [suggestion] = await withStreetPreviews(detectRouteSuggestions(rides));
  expect(suggestion).toMatchObject({ sport: 'ride', activity_count: 3 });
  expect(suggestion!.course.distance_m).toBeGreaterThanOrEqual(750);
  expect(suggestion!.preview?.trail).toBe(true);
  expect(suggestion!.preview?.label?.title).toBe(name);
});
