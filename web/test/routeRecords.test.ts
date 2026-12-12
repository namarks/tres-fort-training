import { afterEach, describe, expect, it, vi } from 'vitest';
import { viewFromHash, hashFor } from '../src/App';
import { AccountChangedError } from '../src/api';
import { nearestRoutePosition, loopDirection, routeDrawing, routeTime } from '../src/routeRecordEditor';
import { scanRouteActivities } from '../src/routeRecordScan';
import { createRouteRecord, fetchRouteEvidence, fetchRouteLeaderboard, participateInRoute, refreshRouteRecords, type CreateRouteRecord, type RouteRefreshPage } from '../src/routeRecordsApi';
import { buildRouteCourse, distanceMeters } from '../../src/routeRecords';
import { encodeRoute } from '../../src/activityRoute';
import { drawCourseEditor } from '../src/RouteCourseMap';
import type { MapKitApi } from '../src/mapkit';

afterEach(() => vi.unstubAllGlobals());

describe('recorded segment navigation', () => {
  it('round-trips activity IDs containing slashes without confusing detail and creation', () => {
    const view = { kind: 'routes' as const, activityId: 'recording:user/id', courseId: null };
    expect(viewFromHash(hashFor(view))).toEqual(view);
    expect(viewFromHash('#routes/abc')).toEqual({ kind: 'routes', courseId: 'abc', activityId: null });
    expect(viewFromHash('#routes')).toEqual({ kind: 'routes', courseId: null, activityId: null });
  });
});

describe('choosing a line on a real track', () => {
  const a = { lat: 37, lon: -122 }, b = { lat: 37, lon: -121.99 };
  it('snaps to the position between GPS samples, not only to the nearest sample', () => {
    expect(nearestRoutePosition([a, b], { lat: 37.0001, lon: -121.995 })).toBeCloseTo(distanceMeters(a, b) / 2, 3);
    expect(nearestRoutePosition([a, b], { lat: 37, lon: -122.01 })).toBe(0);
  });
  it('keeps the selected occurrence when a recorded activity repeats a stretch', () => {
    const points = [a, b, a, b];
    const segment = distanceMeters(a, b);
    expect(nearestRoutePosition(points, { lat: 37, lon: -121.995 }, segment * 2.5)).toBeCloseTo(segment * 2.5, 3);
  });
  it('labels opposite loop directions distinctly', () => {
    const square = [a, b, { lat: 37.01, lon: -121.99 }, { lat: 37.01, lon: -122 }, a];
    expect(loopDirection(square)).toBe('Counterclockwise');
    expect(loopDirection([...square].reverse())).toBe('Clockwise');
  });
  it('fits source and selected paths in one coordinate system', () => {
    const drawing = routeDrawing([a, b]);
    const at = drawing.project({ lat: 37, lon: -121.995 });
    expect(at.x).toBeCloseTo(320);
    expect(at.y).toBeCloseTo(200);
    expect(drawing.path([a, b])).toContain('M32.00,200.00');
  });
  it('formats elapsed time including hours', () => {
    expect(routeTime(61000)).toBe('1:01');
    expect(routeTime(3661000)).toBe('1:01:01');
  });
});

describe('account-owned route requests', () => {
  const payload: CreateRouteRecord = { id: 'stable-id', name: 'Lake loop', activity_id: 'activity/id', evidence_hash: 'digest', kind: 'loop', track_index: 0, start_m: 125, reverse: false };
  const course = { ...payload, owner_id: 'member', points: [], distance_m: 1000, is_owner: true, created_at: 1, sport: 'run' };
  it('retries a frozen creation with the same ID, evidence and reviewed selection after an uncertain response', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValue(new Response(JSON.stringify({ course })));
    vi.stubGlobal('fetch', fetcher);
    const fixed = Object.freeze({ ...payload });
    await expect(createRouteRecord(fixed, 'member')).rejects.toThrow('network');
    await expect(createRouteRecord(fixed, 'member')).resolves.toEqual(course);
    expect(fetcher.mock.calls[0]?.[1].body).toBe(fetcher.mock.calls[1]?.[1].body);
    expect(fetcher.mock.calls[0]?.[1].headers['x-tresfort-account']).toBe('member');
  });
  it('does not acknowledge a creation receipt for a different account', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ course: { ...course, owner_id: 'other' } }))));
    await expect(createRouteRecord(payload, 'member')).rejects.toThrow('unreadable_route_receipt');
  });
  it('pins evidence, refresh, consent and group reads to the reviewed account', async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(new Response('{}')));
    vi.stubGlobal('fetch', fetcher);
    await fetchRouteEvidence('activity/id', 'member');
    await refreshRouteRecords('route/id', 'next', 'member');
    await participateInRoute('route/id', 'group/id', true, false, 'member');
    await fetchRouteLeaderboard('route/id', 'group/id', 'member');
    for (const call of fetcher.mock.calls) expect(call[1].headers['x-tresfort-account']).toBe('member');
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/activities/activity%2Fid/route-record-evidence');
    expect(JSON.parse(fetcher.mock.calls[2]?.[1].body)).toEqual({ enabled: true, include_history: false });
    expect(fetcher.mock.calls[3]?.[0]).toBe('/api/route-records/route%2Fid/leaderboard?group_id=group%2Fid');
  });
  it('propagates account changes rather than treating them as missing data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'account_changed' }), { status: 409 })));
    await expect(fetchRouteEvidence('activity', 'member')).rejects.toBeInstanceOf(AccountChangedError);
  });
});

describe('MapKit editor event contract (SDK stub, without a basemap)', () => {
  function sdk() {
    class Coordinate { constructor(public latitude: number, public longitude: number) {} }
    class Annotation {
      handlers = new Map<string, () => void>();
      draggable = true;
      constructor(public coordinate: Coordinate, _factory: unknown, public options: Record<string, unknown>) {}
      addEventListener(name: string, fn: () => void) { this.handlers.set(name, fn); }
    }
    class MapStub {
      handlers = new Map<string, (event: unknown) => void>();
      overlays: { options: { enabled?: boolean } }[] = [];
      addOverlays(items: typeof this.overlays) { this.overlays.push(...items); }
      addAnnotations() {}
      removeAnnotation() {}
      showItems() {}
      destroy() {}
      addEventListener(name: string, fn: (event: unknown) => void) { this.handlers.set(name, fn); }
      convertPointOnPageToCoordinate(point: { x: number; y: number }) { return new Coordinate(point.y, point.x); }
    }
    vi.stubGlobal('DOMPoint', class { constructor(public x: number, public y: number) {} });
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => 'currentColor' }));
    vi.stubGlobal('document', { createElement: () => ({ className: '', textContent: '', style: {}, setAttribute() {} }) });
    const kit = {
      Map: MapStub, Coordinate, Annotation,
      PolylineOverlay: class { constructor(public points: unknown[], public options: unknown) {} },
      Style: class { constructor(options: unknown) { Object.assign(this, options); } },
      Padding: class {}, load: async () => {}, addEventListener() {},
    } as unknown as MapKitApi;
    return { kit, MapStub, Annotation };
  }
  it('keeps a clicked noisy-loop location while preserving the raw route as context', () => {
    const { kit, MapStub } = sdk();
    const raw = Array.from({ length: 1801 }, (_, i) => {
      const angle = (i % 1800) / 1800 * Math.PI * 2;
      const radius = 150 + (i % 2 ? 0.2 : -0.2);
      return { lat: 37 + Math.sin(angle) * radius / 111195, lon: -122 + Math.cos(angle) * radius / (111195 * Math.cos(37 * Math.PI / 180)), t: 1700000000000 + i * 1000, alt: null };
    });
    const route = encodeRoute([raw])!;
    const circuit = buildRouteCourse(route, { kind: 'loop', track_index: 0, start_m: 0 });
    const target = raw[900]!;
    let chosen = -1;
    const drawn = drawCourseEditor(kit, {} as HTMLElement, raw, true, () => ({ source: raw, snappingSource: circuit.points, selected: circuit.points, loop: true, start: circuit.points[0]!, finish: circuit.points[0]!, active: 'start', position: 0, onPosition: value => { chosen = value; return value; } }));
    const map = drawn.map as unknown as InstanceType<typeof MapStub>;
    map.handlers.get('single-tap')!({ pointOnPage: { x: target.lon, y: target.lat } });
    const selected = buildRouteCourse(route, { kind: 'loop', track_index: 0, start_m: chosen });
    expect(distanceMeters(selected.points[0]!, target)).toBeLessThan(1);
    expect(selected.distance_m).toBeCloseTo(circuit.distance_m, 4);
    expect(map.overlays.every(overlay => overlay.options.enabled === false)).toBe(true);
  });
  it('snaps a dropped marker immediately even when the accepted position remains unchanged', () => {
    const { kit, Annotation } = sdk();
    const a = { lat: 37, lon: -122 }, b = { lat: 37, lon: -121.99 }, source = [a, b];
    const accept = vi.fn(() => 0);
    const drawn = drawCourseEditor(kit, {} as HTMLElement, source, false, () => ({ source, selected: source, loop: false, start: a, finish: b, active: 'start', position: 0, onPosition: accept }));
    const marker = drawn.start as unknown as InstanceType<typeof Annotation>;
    marker.coordinate = { latitude: 37.001, longitude: -122 };
    marker.handlers.get('drag-end')!();
    expect(accept).toHaveBeenCalled();
    expect(marker.coordinate.latitude).toBe(a.lat);
    expect(marker.coordinate.longitude).toBe(a.lon);
  });
});

describe('bounded history checks', () => {
  const page = (next: string | null, extra: Partial<RouteRefreshPage> = {}): RouteRefreshPage => ({ processed: 3, matched: 1, unavailable: 0, ineligible: 0, checked_at: 1, complete: next === null, next_cursor: next, ...extra });
  it('continues through new cursors and finishes only on the API completion flag', async () => {
    const read = vi.fn().mockResolvedValueOnce(page('next')).mockResolvedValueOnce(page(null));
    const progress = vi.fn();
    expect(await scanRouteActivities({ cursor: null, read, cancelled: () => false, progress })).toEqual({ cursor: null, reason: 'complete' });
    expect(read.mock.calls).toEqual([[null], ['next']]);
    expect(progress).toHaveBeenCalledTimes(2);
  });
  it('does not repeat a stalled cursor', async () => {
    const read = vi.fn().mockResolvedValue(page('same'));
    expect(await scanRouteActivities({ cursor: 'same', read, cancelled: () => false, progress: () => {} })).toEqual({ cursor: 'same', reason: 'stalled' });
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('pauses when provider data is unavailable', async () => {
    const read = vi.fn().mockResolvedValue(page('later', { unavailable: 1 }));
    expect(await scanRouteActivities({ cursor: null, read, cancelled: () => false, progress: () => {} })).toEqual({ cursor: 'later', reason: 'unavailable' });
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('bounds each user-triggered check and allows a later continuation', async () => {
    let n = 0;
    const read = vi.fn().mockImplementation(async () => page(`page-${++n}`));
    expect(await scanRouteActivities({ cursor: null, read, cancelled: () => false, progress: () => {}, maxPages: 2 })).toEqual({ cursor: 'page-2', reason: 'limit' });
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('ignores a late page and never requests another after leaving the account or view', async () => {
    let cancelled = false;
    const read = vi.fn().mockImplementation(async () => { cancelled = true; return page('next'); });
    const progress = vi.fn();
    expect(await scanRouteActivities({ cursor: null, read, cancelled: () => cancelled, progress })).toEqual({ cursor: null, reason: 'cancelled' });
    expect(read).toHaveBeenCalledTimes(1);
    expect(progress).not.toHaveBeenCalled();
  });
});
