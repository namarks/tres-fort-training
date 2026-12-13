import { pointAlong, type RouteCoordinate, type RouteCourseGeometry } from '../../src/routeRecords';
import coverage from './streetCoverage.json';

export interface Street {
  name: string;
  area: string;
  city?: string;
  county?: string;
  source?: 'DataSF' | 'U.S. Census Bureau' | 'USGS' | 'Metro';
  points: RouteCoordinate[];
}

export function isTrail(street: Street) {
  return street.source === 'USGS' || street.source === 'Metro';
}

type Layer = typeof coverage[number];
interface Features { names: string[]; areas: string[]; lines: number[][] }
interface Bounds { west: number; east: number; south: number; north: number }
interface Frame extends Bounds { samples?: RouteCoordinate[] }

export function sampleDistances(course: RouteCourseGeometry) {
  return Array.from({ length: 9 }, (_, i) => course.distance_m * (i + 0.5) / 9);
}

const sf = { file: 'sf-streets-v1.json', lat: 37.7, lon: -122.52, county: null,
  bands: [[37.70, -122.52, -122.35], [37.75, -122.52, -122.35], [37.80, -122.52, -122.35]] };
const layers: Layer[] = [sf, ...coverage];

export function mapBounds(course: RouteCourseGeometry): Bounds {
  const xs = course.points.map(p => p.lon), ys = course.points.map(p => p.lat);
  const west = Math.min(...xs), east = Math.max(...xs), south = Math.min(...ys), north = Math.max(...ys);
  // A 724 × 240 single card can have 52 px padding. Account for longitude
  // compression at the course latitude, including the wider frame in Oregon.
  const cosine = Math.cos((north + south) / 2 * Math.PI / 180);
  const dx = Math.max(0.006, (north - south) * 2.7 / cosine, (east - west) * 0.5);
  const dy = Math.max(0.006, (north - south) * 0.5, east - west);
  return { west: west - dx, east: east + dx, south: south - dy, north: north + dy };
}

function overlaps(layer: Layer, box: Bounds) {
  return layer.bands.some(([lat, west, east]) => lat! <= box.north && lat! + 0.05 >= box.south
    && east! >= box.west && west! <= box.east);
}

async function readLayer(layer: Layer, signal: AbortSignal): Promise<Features> {
  // Fixed public files only. No activity, account, coordinate or tile parameters.
  const response = await fetch('/assets/' + layer.file, { signal, credentials: 'omit' });
  if (!response.ok) throw new Error('map_unavailable');
  if (layer === sf) return response.json();
  // An edge cache may have already handled gzip as a content encoding.
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return JSON.parse(new TextDecoder().decode(bytes));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}

function selectStreets(layer: Layer, data: Features, boxes: Frame[]) {
  const source = layer === sf ? 'DataSF' : layer.county ? 'U.S. Census Bureau'
    : layer.file.startsWith('metro-') ? 'Metro' : 'USGS';
  const nearby: Street[] = [];
  // Filter using the packed coordinates before allocating individual points.
  // Include lines that pass through a viewport with both ends outside.
  for (const line of data.lines) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 2; i + 1 < line.length; i += 2) {
      const y = line[i]!, x = line[i + 1]!;
      x0 = Math.min(x, x0); x1 = Math.max(x, x1);
      y0 = Math.min(y, y0); y1 = Math.max(y, y1);
    }
    const west = layer.lon + x0 / 1e5, east = layer.lon + x1 / 1e5;
    const south = layer.lat + y0 / 1e5, north = layer.lat + y1 / 1e5;
    if (!boxes.some(b => {
      if (east < b.west || west > b.east || north < b.south || south > b.north) return false;
      // On a regional overview skip tiny blocks, retaining every line within
      // the naming radius (~200 m) even when it spans less than a pixel.
      return !b.samples || east - west >= (b.east - b.west) / 160 || north - south >= (b.north - b.south) / 80
        || b.samples.some(p => p.lat >= south - 0.002 && p.lat <= north + 0.002
          && p.lon >= west - 0.003 && p.lon <= east + 0.003);
    })) continue;
    const name = data.names[line[0]!], area = data.areas[line[1]!];
    if (typeof name !== 'string' || typeof area !== 'string' || line.length < 6 || line.length % 2) continue;
    const points: RouteCoordinate[] = [];
    for (let i = 2; i < line.length; i += 2) {
      points.push({ lat: layer.lat + line[i]! / 1e5, lon: layer.lon + line[i + 1]! / 1e5 });
    }
    const rural = !layer.county && area.endsWith(' County');
    nearby.push({ name, source, points, area: layer === sf ? area : '',
      city: layer === sf ? 'San Francisco' : rural ? undefined : area || undefined,
      county: layer.county ? layer.county + ' County' : rural ? area : undefined });
  }
  return nearby;
}

// Each search lives in its own worker. Share one download across the shortlist
// and tolerate a missing county or trail inventory independently.
export async function loadStreets(courses: RouteCourseGeometry[]) {
  const boxes = courses.map(course => {
    const bounds = mapBounds(course);
    if (bounds.north - bounds.south < 0.15) return bounds;
    return { ...bounds, samples: sampleDistances(course).map(m => pointAlong(course.points, m)) };
  });
  const needed = layers.filter(layer => boxes.some(box => overlaps(layer, box)));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const results = await Promise.allSettled(needed.map(async layer =>
      selectStreets(layer, await readLayer(layer, controller.signal), boxes)));
    return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  } finally { clearTimeout(timer); }
}
