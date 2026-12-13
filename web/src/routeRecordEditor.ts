import { distanceMeters, routeLengthMeters, type RouteCourseGeometry } from '../../src/routeRecords';
import type { LatLon } from './routeMap';

/** Project onto the recorded line. At repeated crossings, prefer the occurrence
 * near the current slider position; the slider can choose any other occurrence. */
export function nearestRoutePosition(points: readonly LatLon[], at: LatLon, current = 0): number {
  const scale = Math.cos(at.lat * Math.PI / 180);
  let best = Infinity, position = 0, walked = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const x = (b.lon - a.lon) * scale, y = b.lat - a.lat;
    const d = x * x + y * y;
    const fraction = d ? Math.max(0, Math.min(1, (((at.lon - a.lon) * scale) * x + (at.lat - a.lat) * y) / d)) : 0;
    const length = distanceMeters(a, b);
    const candidate = walked + length * fraction;
    const error = distanceMeters(at, { lat: a.lat + (b.lat - a.lat) * fraction, lon: a.lon + (b.lon - a.lon) * fraction });
    if (error < best - 1 || (Math.abs(error - best) <= 1 && Math.abs(candidate - current) < Math.abs(position - current))) {
      best = error; position = candidate;
    }
    walked += length;
  }
  return position;
}

export function loopDirection(points: readonly LatLon[]): 'Clockwise' | 'Counterclockwise' {
  // Shoelace sign on longitude/latitude, with north pointing up.
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    area += a.lon * b.lat - b.lon * a.lat;
  }
  return area < 0 ? 'Clockwise' : 'Counterclockwise';
}

export function courseDirection(course: RouteCourseGeometry) {
  if (course.kind === 'loop') return loopDirection(course.points);
  const a = course.points[0]!, b = course.points.at(-1)!;
  const angle = Math.atan2(((b.lon - a.lon + 540) % 360 - 180) * Math.cos(a.lat * Math.PI / 180), b.lat - a.lat);
  const direction = ['North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest'];
  return direction[(Math.round(angle / (Math.PI / 4)) + 8) % 8] + 'bound';
}

export function routeDistance(meters: number, miles: boolean, from?: number): string {
  const value = (m: number) => (m / (miles ? 1609.344 : 1000)).toFixed(2);
  return `${from === undefined ? '' : value(from) + '–'}${value(meters)} ${miles ? 'mi' : 'km'}`;
}
export function routeTime(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** Every path uses the same fit, so the selected stretch and markers stay aligned. */
export function routeDrawing(points: readonly LatLon[], width = 640, height = 400, padding = 32) {
  const lat = points.reduce((n, p) => n + p.lat, 0) / Math.max(1, points.length);
  const cosine = Math.cos(lat * Math.PI / 180);
  const xs = points.map(p => p.lon * cosine), ys = points.map(p => -p.lat);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const scale = Math.min((width - padding * 2) / (maxX - minX || 1e-6), (height - padding * 2) / (maxY - minY || 1e-6));
  const project = (p: LatLon) => ({ x: width / 2 + (p.lon * cosine - (minX + maxX) / 2) * scale, y: height / 2 + (-p.lat - (minY + maxY) / 2) * scale });
  return { project, path: (line: readonly LatLon[]) => line.map((p, i) => { const q = project(p); return `${i ? 'L' : 'M'}${q.x.toFixed(2)},${q.y.toFixed(2)}`; }).join(' ') };
}

export { routeLengthMeters };
