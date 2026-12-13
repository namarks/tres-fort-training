import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { routeLengthMeters } from '../../src/routeRecords';
import { loadStreets } from '../src/segmentStreetLayers';
import { streetPreview } from '../src/segmentStreets';

afterEach(() => vi.unstubAllGlobals());

const asset = (path: string) => readFileSync(new URL('../public' + path, import.meta.url));
function section(a: number, b: number, c: number, d: number) {
  const points = [{ lat: a, lon: b }, { lat: c, lon: d }];
  return { kind: 'section' as const, points, distance_m: routeLengthMeters(points) };
}

// Straight portions of the public map in each new county, independent of the
// layer origins and lookup tables. Exercise both gzip and edge-decoded files.
it('matches real streets in the surrounding eight Bay Area and three Portland counties', async () => {
  const examples = [
    ['Oakland', 'E 22nd St', section(37.79399, -122.23840, 37.79035, -122.23230)],
    ['Concord', 'N 6th St', section(37.98925, -122.02741, 37.98946, -122.03359)],
    ['San Rafael', 'Las Gallinas Ave', section(38.02001, -122.55153, 38.02606, -122.54776)],
    ['Napa', 'N Newport Dr', section(38.27761, -122.28295, 38.27761, -122.29141)],
    ['San Mateo', 'N Ellsworth Ave', section(37.56734, -122.32514, 37.57294, -122.33125)],
    ['San Jose', 'N Autumn St', section(37.33426, -121.90056, 37.33761, -121.90422)],
    ['Fairfield', 'N Watney Way', section(38.23854, -122.07355, 38.23717, -122.07849)],
    ['Santa Rosa', 'N Dutton Ave', section(38.43718, -122.72862, 38.44185, -122.72897)],
    ['Lake Oswego', 'S Shore Blvd', section(45.40683, -122.67924, 45.40684, -122.68473)],
    ['Portland', 'SE Hawthorne Blvd', section(45.512078, -122.643536, 45.512064, -122.631659)],
    ['Beaverton', 'NW Bronson Rd', section(45.53789, -122.85578, 45.54002, -122.86146)],
  ] as const;
  const get = vi.fn(async (path: string) => new Response(path.includes('41051') ? gunzipSync(asset(path)) : asset(path)));
  vi.stubGlobal('fetch', get);
  const streets = await loadStreets(examples.map(e => e[2]));
  for (const [context, title, course] of examples) {
    expect(streetPreview(course, streets)?.label, context).toEqual({ title, context });
  }
  const paths = get.mock.calls.map(([path]) => path);
  expect(paths.filter(path => path.includes('tiger'))).toHaveLength(11);
  expect(new Set(paths).size).toBe(paths.length);
});

it('keeps the travel direction across cities even if another region fails to load', async () => {
  const course = section(37.848110, -122.260883, 37.857141, -122.259612);
  const other = section(45.512078, -122.643536, 45.512064, -122.631659);
  vi.stubGlobal('fetch', async (path: string) => path.includes('06001') ? new Response(asset(path)) : Response.json({}));
  const streets = await loadStreets([course, other]);
  const reverse = { ...course, points: [...course.points].reverse() };
  expect(streetPreview(course, streets)?.label).toEqual({ title: 'Telegraph Ave', context: 'Oakland to Berkeley' });
  expect(streetPreview(reverse, streets)?.label?.context).toBe('Berkeley to Oakland');
  expect(streetPreview(other, streets)).toBeUndefined();
});

it('follows one road across the Multnomah and Clackamas county files', async () => {
  const course = section(45.46250, -122.62986, 45.46058, -122.62991);
  vi.stubGlobal('fetch', async (path: string) => new Response(asset(path)));
  const preview = streetPreview(course, await loadStreets([course]));
  expect(preview?.label).toEqual({ title: 'SE 32nd Ave', context: 'Portland to Milwaukie' });
  const counties = new Set(preview?.streets.filter(s => s.name === 'SE 32nd Ave').map(s => s.county));
  expect(counties).toEqual(new Set(['Multnomah County', 'Clackamas County']));
});

it('recognizes Leif Erikson Drive where the Census and Metro paths coincide in Forest Park', async () => {
  vi.stubGlobal('fetch', async (path: string) => new Response(asset(path)));
  const streets = await loadStreets([section(45.54718, -122.73562, 45.55730, -122.74899)]);
  const points = streets.find(s => s.name === 'Leif Erikson Drive' && routeLengthMeters(s.points) > 2000)!.points;
  expect(streets.some(s => s.name === 'NW Leif Erikson Dr')).toBe(true);
  const course = { kind: 'section' as const, points, distance_m: routeLengthMeters(points) };
  expect(streetPreview(course, streets)).toMatchObject({
    trail: true, label: { title: 'Leif Erikson Drive', context: 'Portland' },
  });
});

it('drops distant tiny blocks on a 20 km overview and keeps all nine naming samples', async () => {
  const course = section(37.30, -122, 37.48, -122);
  const lines = Array.from({ length: 9 }, (_, i) => {
    const y = 131000 + i * 2000;
    return [0, 0, y - 20, 200000, y + 20, 200000];
  });
  lines.push([0, 0, 131000, 201000, 131040, 201000]);
  vi.stubGlobal('fetch', async (path: string) => path.includes('06085')
    ? Response.json({ names: ['Example Rd'], areas: ['Example'], lines })
    : new Response('', { status: 404 }));
  const streets = await loadStreets([course]);
  expect(streets).toHaveLength(9);
  expect(streetPreview(course, streets)?.label?.title).toBe('Example Rd');
});
