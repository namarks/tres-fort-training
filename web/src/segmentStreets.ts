import { pointAlong, type RouteCoordinate, type RouteCourseGeometry } from '../../src/routeRecords';
import type { RouteSuggestion } from './detectRouteSuggestions';
import { segmentLabel, type SegmentLabel, type SegmentPlace } from './segmentPlaces';

export interface Street { name: string; area: string; points: RouteCoordinate[] }
export interface SegmentPreview { streets: Street[]; label?: SegmentLabel }

interface StreetLayer { names: string[]; areas: string[]; lines: number[][] }

function inRegion({ lat, lon }: RouteCoordinate) {
  return lat >= 37.7 && lat <= 37.84 && lon >= -122.52 && lon <= -122.35;
}

// The same public asset for every member. Coordinates never enter the URL.
// Fetch and project on the existing short-lived worker, only after a search.
export async function withStreetPreviews(items: RouteSuggestion[]): Promise<RouteSuggestion[]> {
  if (!items.some(item => item.course.points.every(inRegion))) return items;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch('/assets/sf-streets-v1.json', { signal: controller.signal, credentials: 'omit' });
    if (!response.ok) return items;
    const layer: StreetLayer = await response.json();
    const streets = layer.lines.map(([name, area, ...xy]) => {
      const points: RouteCoordinate[] = [];
      for (let i = 0; i + 1 < xy.length; i += 2) {
        points.push({ lat: 37.7 + xy[i]! / 1e5, lon: -122.52 + xy[i + 1]! / 1e5 });
      }
      return { name: layer.names[name!]!, area: layer.areas[area!]!, points };
    });
    return items.map(item => ({ ...item, preview: streetPreview(item.course, streets) }));
  } catch {
    // An unavailable map must never prevent review of a timed segment.
    return items;
  } finally { clearTimeout(timer); }
}

export function streetPreview(course: RouteCourseGeometry, streets: Street[]): SegmentPreview | undefined {
  if (!course.points.every(inRegion)) return;
  const xs = course.points.map(p => p.lon), ys = course.points.map(p => p.lat);
  const west = Math.min(...xs), east = Math.max(...xs), south = Math.min(...ys), north = Math.max(...ys);
  // A lone card can be 724 × 240, with up to 52 px of padding and
  // longitude scaled by cos(latitude). Allow the full width on vertical
  // courses, including the wider frame used when labels don't initially fit.
  const xMargin = Math.max(0.006, (north - south) * 3.5, (east - west) * 0.5);
  const yMargin = Math.max(0.006, (north - south) * 0.5, east - west);
  const nearby = streets.filter(({ points }) =>
    !points.every(p => p.lat < south - yMargin) && !points.every(p => p.lat > north + yMargin)
    && !points.every(p => p.lon < west - xMargin) && !points.every(p => p.lon > east + xMargin));
  // Check the path at evenly spaced distances. A road crossing, a parallel
  // street and another road around a corner should not win a name by chance.
  const samples = Array.from({ length: 9 }, (_, i) => {
    const at = course.distance_m * (i + 0.5) / 9;
    return placeAt(pointAlong(course.points, at), pointAlong(course.points, at + 6), nearby);
  });
  if (samples.filter(p => p.area).length < 6) return;
  return { streets: nearby, label: segmentLabel(samples, course.kind === 'loop') };
}

function placeAt(p: RouteCoordinate, forward: RouteCoordinate, streets: Street[]): SegmentPlace {
  const xScale = 111195 * Math.cos(p.lat * Math.PI / 180);
  const dx = (forward.lon - p.lon) * xScale, dy = (forward.lat - p.lat) * 111195;
  const magnitude = Math.hypot(dx, dy);
  let nearest = 200, area: string | undefined;
  const roads = new Map<string, number>();
  for (const { points, name, area: neighborhood } of streets) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!, b = points[i]!;
      const x = (a.lon - p.lon) * xScale, y = (a.lat - p.lat) * 111195;
      const u = (b.lon - a.lon) * xScale, v = (b.lat - a.lat) * 111195;
      const squared = u * u + v * v;
      if (!squared) continue;
      const t = Math.min(1, Math.max(0, -(x * u + y * v) / squared));
      const distance = Math.hypot(x + u * t, y + v * t);
      if (distance < nearest) { nearest = distance; area = neighborhood; }
      if (!name || distance > 22 || magnitude < 1) continue;
      const aligned = Math.abs(dx * u + dy * v) >= 0.9 * magnitude * Math.sqrt(squared);
      if (aligned && distance < (roads.get(name) ?? Infinity)) roads.set(name, distance);
    }
  }
  const [first, second] = [...roads].sort((a, b) => a[1] - b[1]);
  const road = first && (!second || second[1] - first[1] >= 5) ? first[0] : undefined;
  return { road, area, city: area ? 'San Francisco' : undefined };
}
