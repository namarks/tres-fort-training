import { useEffect, useRef, useState } from 'react';
import { pointAlong, type RouteCourseGeometry } from '../../src/routeRecords';
import { SignedOutError, type StateActivity } from './api';
import { routeDistance, routeDrawing, routeTime } from './routeRecordEditor';
import { fetchRouteRecords, type SavedRoute } from './routeRecordsApi';
import { findRouteSuggestions, RECENT_ACTIVITY_LIMIT, type RouteSuggestion } from './routeSuggestions';

export type SuggestionResult = Awaited<ReturnType<typeof findRouteSuggestions>>;

interface Props {
  accountId: string;
  activities: StateActivity[];
  miles: boolean;
  courses: SavedRoute[] | null;
  nextCursor: string | null;
  result: SuggestionResult | null;
  onResult: (result: SuggestionResult | null) => void;
  onReview: (suggestion: RouteSuggestion) => void;
  onSignedOut: (error?: unknown) => void;
}

export function RouteSuggestionsPanel({ accountId, activities, miles, courses, nextCursor, result, onResult, onReview, onSignedOut }: Props) {
  const controller = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [stopped, setStopped] = useState(false);
  useEffect(() => () => controller.current?.abort(), []);

  async function find() {
    if (controller.current || !courses) return;
    controller.current = new AbortController();
    const { signal } = controller.current;
    setProgress('Checking saved segments…');
    setFailed(false); setStopped(false); onResult(null);
    try {
      // The list is paginated. Compare against every saved course, even those
      // the member hasn't opened or scrolled to yet.
      const saved = [...courses];
      const seen = new Set<string>();
      let cursor = nextCursor;
      while (cursor) {
        if (seen.has(cursor)) throw new Error('repeated_route_cursor');
        seen.add(cursor);
        const page = await fetchRouteRecords(accountId, cursor, signal);
        if (signal.aborted) return;
        saved.push(...page.courses);
        cursor = page.next_cursor;
      }
      const found = await findRouteSuggestions(activities, saved, accountId, signal, (checked, total) => {
        if (!signal.aborted) setProgress(checked < total ? `Checking activity ${checked + 1} of ${total}…` : 'Comparing routes…');
      });
      if (!signal.aborted) onResult(found);
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof SignedOutError) onSignedOut(reason);
      else setFailed(true);
    } finally {
      if (!signal.aborted) { controller.current = null; setProgress(null); }
    }
  }
  function stop() {
    controller.current?.abort();
    controller.current = null;
    setStopped(true); setProgress(null);
  }
  const enough = activities.filter(a => a.kind === 'run').length >= 3 || activities.filter(a => a.kind === 'ride').length >= 3;
  return <section className="course-panel route-suggestions" aria-labelledby="suggestions-title">
    <div className="suggestions-header">
      <div><h2 id="suggestions-title">Suggested segments</h2>
        <p>{enough ? 'Find paths you followed in the same direction on at least three runs or three rides.' : 'Suggestions need at least three runs or three rides with recorded GPS.'}</p>
        <p className="muted">Checks up to {RECENT_ACTIVITY_LIMIT} recent runs and rides. Only you see the suggestions. Nothing is saved automatically.</p>
      </div>
      {progress ? <button onClick={stop}>Stop search</button>
        : <button disabled={!courses || !enough} onClick={() => void find()}>{result ? 'Find again' : 'Find segments'}</button>}
    </div>
    {failed && <p role="alert">Couldn’t finish the search. Try again in a moment.</p>}
    <p role="status">{progress ?? (stopped ? 'Search stopped.' : result && <>
      Checked {result.checked} {result.checked === 1 ? 'activity' : 'activities'} · {result.usable} timed {result.usable === 1 ? 'route' : 'routes'}
      {result.unavailable > 0 && ` · ${result.unavailable} unavailable`}.
      {result.limited && ' Only part of your history was checked.'}
      {!result.suggestions.length && (result.usable < 3 ? ' Too few timed routes to compare.' : ' No new repeated segments found.')}
    </>)}</p>
    {!!result?.suggestions.length && <ul className="suggestion-list">
      {result.suggestions.map((item, i) => <li key={i}>
        <SuggestionShape course={item.course} />
        <div><h3 id={`suggestion-${i}`}>{item.name}</h3>
          <p>{routeDistance(item.course.distance_m, miles)} · {item.course.kind === 'loop' ? 'Full loop' : 'Section'} · {item.activity_count} {item.sport === 'run' ? 'runs' : 'rides'}</p>
          <p className="muted">Fastest in this search <strong>{routeTime(item.best_ms)}</strong></p>
        </div>
        <button aria-describedby={`suggestion-${i}`} onClick={() => onReview(item)}>Review segment</button>
      </li>)}
    </ul>}
  </section>;
}

function SuggestionShape({ course }: { course: RouteCourseGeometry }) {
  const { points, distance_m } = course;
  const drawing = routeDrawing(points, 240, 152);
  const at = drawing.project(pointAlong(points, distance_m / 2));
  const next = drawing.project(pointAlong(points, distance_m / 2 + 5));
  const angle = Math.atan2(next.y - at.y, next.x - at.x) * 180 / Math.PI;
  return <svg viewBox="0 0 240 152" aria-hidden="true">
    <path className="course-selection" d={drawing.path(points)} />
    <path className="suggestion-arrow" d="M-14 -14 L16 0 L-14 14 L-8 0 Z" transform={`translate(${at.x} ${at.y}) rotate(${angle})`} />
  </svg>;
}
