import { useEffect, useRef, useState } from 'react';
import { SignedOutError, type StateActivity } from './api';
import { shortDate } from './chartHelpers';
import { SuggestionMap } from './SuggestionMap';
import { courseDirection, routeDistance, routeTime } from './routeRecordEditor';
import { fetchRouteRecords, type SavedRoute } from './routeRecordsApi';
import { findRouteSuggestions, RECENT_ACTIVITY_LIMIT, type RouteSuggestion } from './routeSuggestions';
import { isTrail } from './segmentStreets';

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
        <p className="muted">Checks up to {RECENT_ACTIVITY_LIMIT} recent activities. Only you see the suggestions. Nothing is saved automatically.</p>
      </div>
      {progress ? <button onClick={stop}>Stop search</button>
        : <button disabled={!courses || !enough} onClick={() => void find()}>{result ? 'Find again' : 'Find segments'}</button>}
    </div>
    {failed && <p role="alert">Couldn’t finish the search. Try again in a moment.</p>}
    <p className="muted" role="status">{progress ?? (stopped ? 'Search stopped.' : result && <>
      Checked {result.checked} {result.checked === 1 ? 'activity' : 'activities'} · {result.usable} timed {result.usable === 1 ? 'route' : 'routes'}
      {result.unavailable > 0 && ` · ${result.unavailable} unavailable`}.
      {result.limited && ' Only part of your history was checked.'}
      {!result.suggestions.length && (result.usable < 3 ? ' Too few timed routes to compare.' : ' No new repeated segments found.')}
    </>)}</p>
    {result?.suggestions.some(item => !item.preview) && <p className="muted">Maps cover the Bay Area and greater Portland, Oregon. Where map data is missing, the outline shows the segment and its direction.</p>}
    {result?.suggestions.some(item => item.preview?.streets.some(isTrail)) && <p className="muted">Dashed lines show mapped bike trails. Check local signs for current access.</p>}
    {!!result?.suggestions.length && <ul className="suggestion-list">
      {result.suggestions.map((item, i) => <SuggestionCard key={i} index={i} item={item}
        activity={activities.find(a => a.id === item.activity_id)} miles={miles} onReview={onReview} />)}
    </ul>}
  </section>;
}

function SuggestionCard({ item, index, activity, miles, onReview }: {
  item: RouteSuggestion; index: number; activity?: StateActivity; miles: boolean; onReview: Props['onReview'];
}) {
  const { course, selection, sport } = item;
  const loop = course.kind === 'loop';
  const direction = courseDirection(course);
  const source = activity?.date ? `${shortDate(activity.date)} ${sport}` : `Recorded ${sport}`;
  const distance = routeDistance(course.distance_m, miles);
  const range = loop ? 'Loop' : routeDistance(selection.end_m!, miles, selection.start_m);
  const place = item.preview?.label;
  const title = place?.title ?? [source, selection.track_index > 0 && `Part ${selection.track_index + 1}`, range].filter(Boolean).join(' · ');
  const detail = [place?.context ?? item.preview?.locality ?? activity?.name?.trim(), direction].filter(Boolean).join(' · ');
  const type = item.preview?.trail ? (loop ? 'Trail loop' : 'Trail section') : (loop ? 'Full loop' : 'Section');
  const id = `suggestion-${index}`;
  return <li>
    <SuggestionMap course={course} streets={item.preview?.streets ?? []} label={`${title}, ${direction}`} />
    <div className="suggestion-info">
      <h3 id={id}>{title}</h3>
      <p className="muted" id={`${id}-detail`}>{detail}</p>
      <p className="suggestion-stats">{distance} · {type} · {item.activity_count} {sport === 'run' ? 'runs' : 'rides'}</p>
      <p className="muted">Fastest in this search <strong>{routeTime(item.best_ms)}</strong></p>
      <button aria-describedby={`${id} ${id}-detail`} onClick={() => onReview(item)}>Review segment</button>
    </div>
  </li>;
}
