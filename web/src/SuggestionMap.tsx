import { useEffect, useMemo, useRef, useState } from 'react';
import type { RouteCourseGeometry } from '../../src/routeRecords';
import { courseArrow, CourseShape } from './RouteCourseMap';
import { routeDrawing } from './routeRecordEditor';
import type { Street } from './segmentStreets';

interface Point { x: number; y: number }
interface Size { width: number; height: number }
interface Span extends Point { dx: number; dy: number; length: number }
interface Label extends Point { name: string; angle: number }
interface Box extends Point { halfWidth: number; halfHeight: number }

/** Clip before ranking streets. Both ends of a long block can be off screen. */
function visibleSpan(a: Point, b: Point, { width, height }: Size): Span | null {
  const dx = b.x - a.x, dy = b.y - a.y;
  let from = 0, to = 1;
  for (const [start, delta, limit] of [[a.x, dx, width], [a.y, dy, height]] as const) {
    if (!delta) {
      if (start < 0 || start > limit) return null;
    } else {
      const edge = -start / delta, far = (limit - start) / delta;
      from = Math.max(from, Math.min(edge, far));
      to = Math.min(to, Math.max(edge, far));
    }
  }
  if (from >= to || (!dx && !dy)) return null;
  return {
    x: a.x + dx * from, y: a.y + dy * from,
    dx: dx * (to - from), dy: dy * (to - from), length: Math.hypot(dx, dy) * (to - from),
  };
}

function streetLayer(streets: Street[], size: Size, project: ReturnType<typeof routeDrawing>['project'],
  course: Point[], arrow: Point) {
  const { width, height } = size;
  const paths: string[] = [];
  const roads = new Map<string, { name: string; length: number; spans: Span[] }>();
  for (const { name, points } of streets) {
    for (let i = 1; i < points.length; i++) {
      const span = visibleSpan(project(points[i - 1]!), project(points[i]!), size);
      if (!span) continue;
      const { x, y, dx, dy } = span;
      paths.push(`M${x.toFixed(1)},${y.toFixed(1)}L${(x + dx).toFixed(1)},${(y + dy).toFixed(1)}`);
      const road = roads.get(name) ?? { name, length: 0, spans: [] };
      road.length += span.length;
      road.spans.push(span);
      roads.set(name, road);
    }
  }

  // Reserve the gates, arrow, attribution and the route itself, including
  // straight sections with few recorded points.
  const taken: Box[] = [course[0]!, course.at(-1)!, arrow].map(p => ({ ...p, halfWidth: 20, halfHeight: 20 }));
  taken.push({ x: width - 52, y: height - 12, halfWidth: 52, halfHeight: 12 });
  const route: Point[] = [];
  for (let i = 1; i < course.length; i++) {
    const a = course[i - 1]!, b = course[i]!;
    const count = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 8);
    for (let j = 0; j < count; j++) route.push({
      x: a.x + (b.x - a.x) * j / count, y: a.y + (b.y - a.y) * j / count,
    });
  }
  const labels: Label[] = [];
  // Label each street once. Prefer long visible streets over short side roads,
  // keeping names upright even when the source line was recorded in reverse.
  roadsByLength: for (const road of [...roads.values()].sort((a, b) => b.length - a.length)) {
    if (labels.length >= Math.ceil(width / 55)) break;
    const { name } = road;
    const half = name.length * 3.3 + 4;
    if (!name || road.length < half * 1.5) continue;
    for (const span of road.spans.sort((a, b) => b.length - a.length)) {
      const { dx, dy, length } = span;
      const cos = dx / length, sin = dy / length;
      const halfWidth = half * Math.abs(cos) + 9 * Math.abs(sin);
      const halfHeight = half * Math.abs(sin) + 9 * Math.abs(cos);
      const angle = dx === 0 ? -90 : Math.atan(dy / dx) * 180 / Math.PI;
      for (const fraction of length > 80 ? [0.5, 0.25, 0.75] : [0.5]) {
        const cx = span.x + fraction * dx, cy = span.y + fraction * dy;
        // Where the route follows the street, try its name alongside the
        // line. In the label's own axes, reject any route crossing the text.
        const offset = route.some(p => (p.x - cx) ** 2 + (p.y - cy) ** 2 < 25) ? 16 : 0;
        const x = cx + offset * sin, y = cy - offset * cos;
        if (x < halfWidth + 4 || x > width - halfWidth - 4 || y < halfHeight + 4 || y > height - halfHeight - 4) continue;
        if (taken.some(b => Math.abs(b.x - x) < b.halfWidth + halfWidth && Math.abs(b.y - y) < b.halfHeight + halfHeight)) continue;
        if (route.some(p => Math.abs((p.x - x) * cos + (p.y - y) * sin) < half + 5
          && Math.abs((p.y - y) * cos - (p.x - x) * sin) < 14)) continue;
        taken.push({ x, y, halfWidth: halfWidth + 12, halfHeight: halfHeight + 10 });
        labels.push({ x, y, angle, name });
        continue roadsByLength;
      }
    }
  }
  return { path: paths.join(''), labels };
}

/** The viewport, road labels and course are all drawn locally in CSS pixels. */
export function SuggestionMap({ course, label, streets }: { course: RouteCourseGeometry; label: string; streets: Street[] }) {
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 360, height: 220 });
  useEffect(() => {
    if (!host.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width > 64 && height > 64) setSize({ width, height });
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);

  const { points } = course;
  const start = points[0]!, finish = points.at(-1)!;
  const { drawing, arrow, path, labels, stroke } = useMemo(() => {
    const arrow = courseArrow(points);
    const frame = (padding: number) => {
      const drawing = routeDrawing(points, size.width, size.height, padding);
      const layer = streetLayer(streets, size, drawing.project, points.map(drawing.project), drawing.project(arrow.at));
      // About twelve metres on the ground, bounded for very short and long routes.
      const stroke = Math.min(9, Math.max(1.5, drawing.project(start).y - drawing.project({ ...start, lat: start.lat + 0.00011 }).y));
      return { drawing, arrow, ...layer, stroke };
    };
    const fit = frame(32);
    // A short loop can hide all the nearby street names. Widen the frame
    // only when it reveals a label and the course still spans half the card.
    if (streets.length && !fit.labels.length && Math.min(size.width, size.height) >= 208) {
      const wider = frame(52);
      if (wider.labels.length) return wider;
    }
    return fit;
  }, [points, start, streets, size]);
  const description = path ? [`Street map of ${label}`, ...labels.map(l => l.name)].join(', ') : `Route outline of ${label}`;
  return <div className="suggestion-map" ref={host}>
    <svg viewBox={`0 0 ${size.width} ${size.height}`} role="img" aria-label={description}>
      {path && <g fill="none" strokeLinecap="round">
        <path className="suggestion-street-edge" d={path} strokeWidth={stroke + 1.5} />
        <path className="suggestion-street" d={path} strokeWidth={stroke} />
      </g>}
      {labels.map(({ name, x, y, angle }) => <text key={name} className="suggestion-street-name"
        transform={`translate(${x},${y}) rotate(${angle})`} textAnchor="middle" dominantBaseline="central">{name}</text>)}
      <CourseShape drawing={drawing} selected={points} start={start} finish={finish}
        loop={course.kind === 'loop'} arrow={arrow} />
    </svg>
    <span className="suggestion-map-caption">{path ? 'Streets · DataSF' : 'Route outline'}</span>
  </div>;
}
