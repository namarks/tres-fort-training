import { useEffect, useMemo, useRef, useState } from 'react';
import { pointAlong, routeLengthMeters } from '../../src/routeRecords';
import { accentColor, loadMapKit, onMapKitFailure, routeMapOptions, type MapKitApi, type MapKitAnnotation, type MapKitMap } from './mapkit';
import { nearestRoutePosition, routeDrawing } from './routeRecordEditor';
import type { LatLon } from './routeMap';

interface Coordinate { latitude: number; longitude: number }
interface EditableAnnotation extends MapKitAnnotation {
  coordinate: Coordinate;
  draggable: boolean;
  addEventListener(type: string, callback: (event: { coordinate?: Coordinate }) => void): void;
}
interface EditableMap extends MapKitMap {
  addEventListener(type: 'single-tap', callback: (event: { pointOnPage: DOMPoint }) => void): void;
  convertPointOnPageToCoordinate(point: DOMPoint): Coordinate;
}
type Boundary = 'start' | 'finish';
interface Props {
  source: LatLon[];
  /** Loops use the builder's compacted, unrotated circuit for positions. */
  snappingSource?: LatLon[];
  selected: LatLon[];
  loop: boolean;
  start: LatLon;
  finish: LatLon;
  active?: Boundary;
  position?: number;
  onPosition?: (meters: number) => number | undefined;
}

export function courseArrow(selected: LatLon[]) {
  const length = routeLengthMeters(selected);
  const at = pointAlong(selected, length * 0.55), next = pointAlong(selected, Math.min(length, length * 0.55 + 5));
  const angle = Math.atan2((next.lon - at.lon) * Math.cos(at.lat * Math.PI / 180), next.lat - at.lat) * 180 / Math.PI;
  return { at, angle };
}

/** Imperative MapKit adapter. Kept separate so event contracts can be checked
 * without substituting a pretend basemap in the product. */
export function drawCourseEditor(kit: MapKitApi, parent: HTMLElement, source: LatLon[], loop: boolean, latest: () => Props) {
  const map = new kit.Map(parent, routeMapOptions('detail')) as EditableMap;
  const coordinate = (p: LatLon) => new kit.Coordinate(p.lat, p.lon) as Coordinate;
  const sourceStyle = new kit.Style({ strokeColor: getComputedStyle(parent).getPropertyValue('--muted').trim(), strokeOpacity: 0.55, lineWidth: 4, lineJoin: 'round' });
  // Visual lines must not intercept single taps by selecting an overlay.
  const outline = new kit.PolylineOverlay(source.map(coordinate), { style: sourceStyle, enabled: false });
  const line = new kit.PolylineOverlay([], { style: new kit.Style({ strokeColor: accentColor(parent), lineWidth: 5, lineJoin: 'round', lineCap: 'round' }), enabled: false });
  map.addOverlays([outline, line]);
  map.showItems([outline], { animate: false, padding: new kit.Padding(50, 50, 50, 50) });
  const place = (at: Coordinate, boundary: Boundary) => {
    const current = latest();
    if (current.active !== boundary || !current.onPosition) return boundary === 'start' ? current.start : current.finish;
    const track = current.snappingSource ?? source;
    const snapped = nearestRoutePosition(track, { lat: at.latitude, lon: at.longitude }, current.position);
    const accepted = current.onPosition(snapped);
    return pointAlong(track, accepted ?? snapped);
  };
  const marker = (at: LatLon, boundary: Boundary) => {
    const label = boundary === 'start' ? (loop ? 'S/F' : 'S') : 'F';
    const annotation = new kit.Annotation(coordinate(at), () => {
      const el = document.createElement('div');
      el.className = `course-marker ${boundary}`;
      el.textContent = label;
      el.setAttribute('aria-label', loop ? 'Start and finish' : boundary === 'start' ? 'Start' : 'Finish');
      return el;
    }, { draggable: latest().active === boundary, animates: false, calloutEnabled: false, displayPriority: 1000, anchorOffset: new DOMPoint(0, -17) }) as EditableAnnotation;
    annotation.addEventListener('drag-end', () => {
      // Drag-end commits coordinate. Snap even if React's state stays the same.
      annotation.coordinate = coordinate(place(annotation.coordinate, boundary));
    });
    return annotation;
  };
  const startMarker = marker(latest().start, 'start');
  const finishMarker = loop ? null : marker(latest().finish, 'finish');
  const arrowElement = document.createElement('div');
  arrowElement.className = 'course-direction'; arrowElement.textContent = '↑';
  arrowElement.setAttribute('aria-hidden', 'true');
  const arrowMarker = new kit.Annotation(coordinate(latest().start), () => arrowElement, { enabled: false, animates: false, calloutEnabled: false, anchorOffset: new DOMPoint(0, -15) });
  map.addAnnotations([startMarker, ...(finishMarker ? [finishMarker] : []), arrowMarker]);
  map.addEventListener('single-tap', event => {
    const current = latest();
    if (current.active) place(map.convertPointOnPageToCoordinate(event.pointOnPage), current.active);
  });
  return { map, line, start: startMarker, finish: finishMarker, arrow: arrowMarker, arrowElement, coordinate };
}

/** The actual activity on Apple Maps. Sliders remain usable if Apple Maps fails. */
export function RouteCourseMap(props: Props) {
  const { source, selected, loop, start, finish } = props;
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const drawn = useRef<ReturnType<typeof drawCourseEditor> | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [ready, setReady] = useState(0);
  const arrow = useMemo(() => courseArrow(selected), [selected]);

  useEffect(() => {
    if (unavailable || !host.current) return;
    const parent = host.current;
    let live = true;
    let map: EditableMap | null = null;
    const stopWatching = onMapKitFailure(() => { if (live) setUnavailable(true); });
    loadMapKit().then(kit => {
      if (!live) return;
      const editor = drawCourseEditor(kit, parent, source, loop, () => latest.current);
      map = editor.map;
      drawn.current = editor;
      setReady(n => n + 1);
    }).catch(() => { if (live) setUnavailable(true); });
    return () => { live = false; stopWatching(); drawn.current = null; map?.destroy(); };
  }, [source, loop, unavailable]);

  useEffect(() => {
    const current = drawn.current;
    if (!current) return;
    current.line.points = selected.map(current.coordinate);
    current.start.coordinate = current.coordinate(start);
    current.start.draggable = props.active === 'start';
    if (current.finish) {
      current.finish.coordinate = current.coordinate(finish);
      current.finish.draggable = props.active === 'finish';
    }
    current.arrow.coordinate = current.coordinate(arrow.at);
    current.arrowElement.style.transform = `rotate(${arrow.angle}deg)`;
  }, [selected, start, finish, props.active, arrow, ready]);

  if (!unavailable) return <div ref={host} className="course-map" role="group" aria-label="Route on Apple Maps" />;
  const drawing = routeDrawing(source);
  return <div className="course-map-fallback">
    <p role="status">{props.onPosition ? 'Map unavailable. The recorded route shape is shown below; use the position controls to choose your line.' : 'Map unavailable. The recorded segment shape is shown below without a basemap.'}</p>
    <svg viewBox="0 0 640 400" role="img" aria-label="Recorded route shape, without a basemap">
      <path d={drawing.path(source)} className="course-source" />
      <CourseShape drawing={drawing} selected={selected} start={start} finish={finish} loop={loop} arrow={arrow} />
    </svg>
  </div>;
}

export function CourseShape({ drawing, selected, start, finish, loop, arrow }: Pick<Props, 'selected' | 'start' | 'finish' | 'loop'> & {
  drawing: ReturnType<typeof routeDrawing>; arrow: ReturnType<typeof courseArrow>;
}) {
  const first = drawing.project(start), last = drawing.project(finish), direction = drawing.project(arrow.at);
  return <g className="course-map-fallback">
    <path d={drawing.path(selected)} className="course-selection" />
    <g transform={`translate(${direction.x}, ${direction.y}) rotate(${arrow.angle})`}><text className="course-svg-arrow" textAnchor="middle" dominantBaseline="central">↑</text></g>
    <g transform={`translate(${first.x},${first.y})`}><circle className="course-svg-marker" r="18" /><text textAnchor="middle" dominantBaseline="central">{loop ? 'S/F' : 'S'}</text></g>
    {!loop && <g transform={`translate(${last.x},${last.y})`}><circle className="course-svg-marker finish" r="18" /><text textAnchor="middle" dominantBaseline="central">F</text></g>}
  </g>;
}
