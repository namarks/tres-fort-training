import { pointAlong, type RouteCoordinate, type RouteCourseGeometry } from '../../src/routeRecords';
import { needsTrailMatch, type RouteSuggestion } from './detectRouteSuggestions';
import { agreedTrail, locality, segmentLabel, type SegmentLabel } from './segmentPlaces';
import { isTrail, loadStreets, mapBounds, type Street } from './segmentStreetLayers';
export { isTrail, type Street } from './segmentStreetLayers';

export interface SegmentPreview { streets: Street[]; label?: SegmentLabel; trail?: boolean; locality?: string }

export async function withStreetPreviews(items: RouteSuggestion[]): Promise<RouteSuggestion[]> {
  try {
    const streets = await loadStreets(items.map(item => item.course));
    return items.flatMap(item => {
      const preview = streetPreview(item.course, streets);
      if (needsTrailMatch(item) && !preview?.trail) return [];
      return preview ? [{ ...item, preview }] : [item];
    });
  } catch {
    return items.filter(item => !needsTrailMatch(item));
  }
}

export function streetPreview(course: RouteCourseGeometry, streets: Street[]): SegmentPreview | undefined {
  const { west, south, north, east } = mapBounds(course);
  const nearby = streets.filter(({ points }) =>
    !points.every(p => p.lat < south) && !points.every(p => p.lat > north)
    && !points.every(p => p.lon < west) && !points.every(p => p.lon > east));
  if (!nearby.length) return;
  const samples = Array.from({ length: 9 }, (_, i) => {
    const at = course.distance_m * (i + 0.5) / 9;
    return placeAt(pointAlong(course.points, at), pointAlong(course.points, at + 6), nearby);
  });
  if (samples.filter(p => p.covered).length < 6) return;
  const label = segmentLabel(samples, course.kind === 'loop');
  return { streets: mapContext(nearby), label, trail: !!agreedTrail(samples), locality: locality(samples) };
}

// A long ride can span several counties. Match against the complete data
// above, but keep the thumbnail's SVG and the worker message bounded.
function mapContext(streets: Street[]) {
  const maxPoints = 24_000;
  if (streets.reduce((n, s) => n + s.points.length, 0) <= maxPoints) return streets;
  const ranked = streets.map(street => {
    let extent = 0;
    const start = street.points[0]!;
    for (const p of street.points) {
      extent = Math.max(extent, Math.abs(p.lat - start.lat), Math.abs(p.lon - start.lon));
    }
    return { street, extent };
  }).sort((a, b) => b.extent - a.extent);
  let remaining = maxPoints;
  const context: Street[] = [];
  for (const { street } of ranked) {
    if (street.points.length > remaining) continue;
    remaining -= street.points.length;
    context.push(street);
    if (remaining < 2) break;
  }
  return context;
}

function placeAt(p: RouteCoordinate, forward: RouteCoordinate, streets: Street[]) {
  const xScale = 111195 * Math.cos(p.lat * Math.PI / 180);
  const dx = (forward.lon - p.lon) * xScale, dy = (forward.lat - p.lat) * 111195;
  const magnitude = Math.hypot(dx, dy);
  let nearest = 200, closest: Street | undefined;
  const matches = new Map<string, { street: Street; distance: number }>();
  for (const street of streets) {
    const { points, name } = street;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!, b = points[i]!;
      if (Math.min(a.lat, b.lat) > p.lat + 0.002 || Math.max(a.lat, b.lat) < p.lat - 0.002
        || Math.min(a.lon, b.lon) > p.lon + 0.003 || Math.max(a.lon, b.lon) < p.lon - 0.003) continue;
      const x = (a.lon - p.lon) * xScale, y = (a.lat - p.lat) * 111195;
      const u = (b.lon - a.lon) * xScale, v = (b.lat - a.lat) * 111195;
      const squared = u * u + v * v;
      if (!squared) continue;
      const t = Math.min(1, Math.max(0, -(x * u + y * v) / squared));
      const distance = Math.hypot(x + u * t, y + v * t);
      if (distance < nearest) { nearest = distance; closest = street; }
      if (distance > 22 || magnitude < 1) continue;
      const aligned = Math.abs(dx * u + dy * v) >= 0.9 * magnitude * Math.sqrt(squared);
      if (!aligned) continue;
      // Keep even unnamed alternatives. A nearby parallel street must not
      // lend its name to a trail (or vice versa) when GPS cannot tell.
      const key = (isTrail(street) ? 'trail:' : 'road:') + name.toLowerCase();
      if (distance < (matches.get(key)?.distance ?? Infinity)) matches.set(key, { street, distance });
    }
  }
  const [first, second] = [...matches.values()].sort((a, b) => a.distance - b.distance);
  const best = first && (!second || second.distance - first.distance >= 5) ? first.street : undefined;
  return { covered: !!closest, area: closest?.area, city: closest?.city, county: closest?.county,
    road: best && !isTrail(best) ? best.name : undefined,
    trail: best && isTrail(best) ? best.name : undefined };
}
