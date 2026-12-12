import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, SignedOutError, type StateResponse } from './api';
import { RouteCourseMap } from './RouteCourseMap';
import { RouteRecordCreator } from './RouteRecordCreator';
import { RouteSuggestionsPanel, type SuggestionResult } from './RouteSuggestionsPanel';
import type { RouteSuggestion } from './routeSuggestions';
import { prefersMiles } from './model';
import { routableActivityIds } from './routeMap';
import { routeDistance, routeTime } from './routeRecordEditor';
import { scanRouteActivities } from './routeRecordScan';
import {
  deleteRouteRecord, excludeRouteAttempt, exclusionConflictAttempt, fetchRouteGroups, fetchRouteLeaderboard, fetchRouteRecord,
  fetchRouteRecords, participateInRoute, publishRouteRecord, refreshRouteRecords,
  type RouteAttempt, type RouteLeaderboard, type RouteRecordDetail, type SavedRoute,
} from './routeRecordsApi';

interface Props {
  accountId: string;
  state: StateResponse;
  courseId: string | null;
  activityId: string | null;
  onSignedOut: (error?: unknown) => void;
}
export function RouteRecordsPage(props: Props) {
  const miles = prefersMiles();
  return <><nav className="plan-tabs" aria-label="Activity pages"><a href="#activity">History</a><a href="#routes" aria-current="page">Routes</a></nav>
    {props.courseId ? <RouteDetail key={`${props.accountId}:${props.courseId}`} courseId={props.courseId} accountId={props.accountId} miles={miles} onSignedOut={props.onSignedOut} />
      : <RouteBrowser key={props.accountId} accountId={props.accountId} activityId={props.activityId} state={props.state} miles={miles} onSignedOut={props.onSignedOut} />}
  </>;
}

function RouteBrowser({ accountId, activityId, state, miles, onSignedOut }: Omit<Props, 'courseId'> & { miles: boolean }) {
  // Keep the shortlist while reviewing a choice. Leaving Routes, opening a
  // saved course or changing accounts discards it, including all coordinates.
  const [result, setResult] = useState<SuggestionResult | null>(null);
  const [selected, setSelected] = useState<RouteSuggestion>();
  function openEditor(id: string, suggestion?: RouteSuggestion) {
    setSelected(suggestion);
    window.location.hash = `#routes/new/${encodeURIComponent(id)}`;
  }
  if (activityId) return <RouteRecordCreator key={activityId} activityId={activityId} accountId={accountId} miles={miles}
    suggestion={selected?.activity_id === activityId ? selected : undefined} onSignedOut={onSignedOut} />;
  return <RouteList accountId={accountId} state={state} miles={miles} onSignedOut={onSignedOut}
    result={result} setResult={setResult} openEditor={openEditor} />;
}

function RouteList({ accountId, state, miles, onSignedOut, result, setResult, openEditor }: Pick<Props, 'accountId' | 'state' | 'onSignedOut'> & {
  miles: boolean; result: SuggestionResult | null; setResult: (value: SuggestionResult | null) => void;
  openEditor: (id: string, suggestion?: RouteSuggestion) => void;
}) {
  const [courses, setCourses] = useState<SavedRoute[] | null>(null);
  const [error, setError] = useState(false);
  const [source, setSource] = useState('');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    let live = true;
    alive.current = true;
    fetchRouteRecords(accountId).then(result => { if (live) { setCourses(result.courses); setNextCursor(result.next_cursor); } }).catch(reason => {
      if (!live) return;
      if (reason instanceof SignedOutError) onSignedOut(reason); else setError(true);
    });
    return () => { live = false; alive.current = false; };
  }, [accountId, onSignedOut]);
  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const result = await fetchRouteRecords(accountId, nextCursor);
      if (!alive.current) return;
      setCourses(current => [...(current ?? []), ...result.courses.filter(course => !current?.some(saved => saved.id === course.id))]);
      setNextCursor(result.next_cursor !== nextCursor ? result.next_cursor : null);
    } catch (reason) { if (alive.current) { if (reason instanceof SignedOutError) onSignedOut(reason); else setError(true); } }
    finally { if (alive.current) setLoadingMore(false); }
  }
  const activities = useMemo(() => {
    const routable = routableActivityIds(state);
    return state.external_activities.filter(a => a.user_id === accountId && a.canonical === 1 && a.duplicate_of === null
      && a.deleted_at === null && (routable.has(a.id) || a.source === 'fit') && (a.kind === 'run' || a.kind === 'ride'))
      .sort((a, b) => b.date.localeCompare(a.date) || (b.start_date_local_ms ?? 0) - (a.start_date_local_ms ?? 0));
  }, [state, accountId]);
  return <main className="route-records-page">
    <div className="course-heading"><div><h1>Routes</h1><p className="muted">Your best recorded times on familiar ground.</p></div></div>
    <section className="course-create-card"><div><h2>Create a segment</h2><p>Choose a recorded run or ride, then mark a section or a full loop.</p></div>
      <label className="course-field">Source activity<select value={source} onChange={event => setSource(event.target.value)}><option value="">Choose an activity</option>{activities.map(a => <option key={a.id} value={a.id}>{a.date} · {a.name || (a.kind === 'run' ? 'Run' : 'Ride')}</option>)}</select></label>
      <button className="primary" disabled={!source} onClick={() => openEditor(source)}>Choose segment</button>
      {!activities.length && <p className="muted">A recorded GPS run or ride will appear here after it syncs.</p>}
    </section>
    <RouteSuggestionsPanel accountId={accountId} activities={activities} miles={miles} courses={error ? null : courses}
      nextCursor={nextCursor} result={result} onResult={setResult} onSignedOut={onSignedOut}
      onReview={item => openEditor(item.activity_id, item)} />
    <section aria-labelledby="saved-routes-title"><h2 id="saved-routes-title">Saved segments</h2>
      {error ? <p role="alert">Segments could not be loaded. Reload this page to try again.</p> : courses === null ? <p role="status">Loading segments…</p> : courses.length === 0 ? <p className="muted">Your saved segments and segments shared by your groups will appear here.</p> : <ul className="course-list">{courses.map(course => <li key={course.id}><a href={`#routes/${encodeURIComponent(course.id)}`}><span><strong>{course.name}</strong><span className="muted">{routeDistance(course.distance_m, miles)} · {course.sport === 'run' ? 'Run' : 'Ride'} · {course.kind === 'loop' ? 'Full loop' : 'Section'}{!course.is_owner ? ' · Group segment' : ''}</span></span><span className="course-list-best">{course.best ? <><strong>{routeTime(course.best.elapsed_ms)}</strong><span className="muted">Your best recorded time</span></> : 'View segment →'}</span></a></li>)}</ul>}
    </section>
    {nextCursor && <button disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? 'Loading…' : 'Load more segments'}</button>}
    <RouteMethodology />
  </main>;
}

function RouteDetail({ accountId, courseId, miles, onSignedOut }: { accountId: string; courseId: string; miles: boolean; onSignedOut: Props['onSignedOut'] }) {
  const [detail, setDetail] = useState<RouteRecordDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
  const [groupId, setGroupId] = useState('');
  const [history, setHistory] = useState(false);
  const [board, setBoard] = useState<RouteLeaderboard | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [bestExclusions, setBestExclusions] = useState<BestTimeExclusion[]>([]);
  const pendingAttemptWrites = useRef(new Map<string, { attempt: RouteAttempt; excluded: boolean }>());
  const alive = useRef(true);
  const scanEpoch = useRef(0);
  const checkingRef = useRef(false);
  const revision = useRef(0);
  const publication = detail?.publications.find(p => p.group_id === groupId);
  useEffect(() => {
    alive.current = true;
    let live = true;
    Promise.all([fetchRouteRecord(courseId, accountId), fetchRouteGroups(accountId)]).then(([found, memberships]) => {
      if (!live) return;
      setDetail(found); setGroups(memberships.groups); setGroupId(found.publications[0]?.group_id ?? '');
    }).catch(reason => {
      if (!live) return;
      if (reason instanceof SignedOutError) onSignedOut(reason); else setError('This segment could not be loaded. It may no longer be shared with you.');
    });
    return () => { live = false; alive.current = false; scanEpoch.current++; };
  }, [accountId, courseId, onSignedOut]);
  useEffect(() => { setHistory(publication?.participation?.include_history ?? false); }, [groupId, publication?.participation?.include_history]);
  useEffect(() => {
    let live = true;
    setBoard(null); setBoardError(null);
    if (publication) fetchRouteLeaderboard(courseId, groupId, accountId).then(result => { if (live) setBoard(result); }).catch(reason => {
      if (!live) return;
      if (reason instanceof SignedOutError) onSignedOut(reason); else setBoardError('The group board is unavailable. Membership or sharing may have changed.');
    });
    return () => { live = false; };
  }, [accountId, courseId, groupId, publication, onSignedOut]);
  async function reload() {
    const token = ++revision.current;
    const found = await fetchRouteRecord(courseId, accountId);
    if (alive.current && revision.current === token) setDetail(found);
  }
  async function action(work: () => Promise<unknown>) {
    if (busy || checkingRef.current) return;
    setBusy(true); setError(null);
    try { await work(); if (alive.current) await reload(); }
    catch (reason) {
      if (!alive.current) return;
      if (reason instanceof SignedOutError) onSignedOut(reason); else setError('The change has not been confirmed. Retry the same action, or reload to check its current state.');
    } finally { if (alive.current) setBusy(false); }
  }
  async function changeAttempt(attempt: RouteAttempt, excluded: boolean, rememberBest = false) {
    if (busy || checkingRef.current) return;
    const pending = pendingAttemptWrites.current.get(attempt.id);
    const reviewed = pending?.excluded === excluded ? pending.attempt : attempt;
    pendingAttemptWrites.current.set(reviewed.id, { attempt: reviewed, excluded });
    setBusy(true); setError(null);
    // The best may be outside the 100-row history page. Retain the exact
    // reviewed attempt before sending so even an uncertain response can be
    // reversed without losing its ID or evidence hash when the best changes.
    if (excluded && rememberBest) setBestExclusions(current => current.some(item => item.attempt.id === reviewed.id)
      ? current : [...current, { attempt: reviewed, confirmed: false }]);
    let committed = false;
    try {
      const acknowledged = await excludeRouteAttempt(courseId, reviewed, excluded, accountId);
      if (!alive.current) return;
      committed = true;
      pendingAttemptWrites.current.delete(reviewed.id);
      setBestExclusions(current => excluded
        ? current.map(item => item.attempt.id === reviewed.id ? { attempt: acknowledged, confirmed: true } : item)
        : current.filter(item => item.attempt.id !== reviewed.id));
      setDetail(current => current && applyAttemptCorrection(current, acknowledged));
      await reload();
    } catch (reason) {
      if (!alive.current) return;
      if (reason instanceof SignedOutError) { onSignedOut(reason); return; }
      if (committed) { setError('The correction was saved, but the latest records could not be loaded. Reload to see the updated results.'); return; }
      if (reason instanceof ApiError && reason.status === 409) {
        pendingAttemptWrites.current.delete(reviewed.id);
        const currentAttempt = exclusionConflictAttempt(reason, reviewed);
        if (currentAttempt) {
          setBestExclusions(current => current.map(item => item.attempt.id === reviewed.id
            ? { attempt: currentAttempt, confirmed: true } : item));
          setDetail(current => current && applyAttemptCorrection(current, currentAttempt));
          setError('This attempt changed before your correction was saved. Review its current state and retry the action.');
        } else setError('This attempt’s source evidence changed. Reload and review the current attempt before correcting it.');
        // Refresh the read model, but never automatically resubmit a correction.
        try { await reload(); } catch (refreshError) { if (alive.current && refreshError instanceof SignedOutError) onSignedOut(refreshError); }
      } else setError('The correction has not been confirmed. Retry the same action, or use Undo to request that the attempt be included.');
    } finally { if (alive.current) setBusy(false); }
  }
  async function check() {
    if (checkingRef.current || busy) return;
    checkingRef.current = true;
    const token = ++scanEpoch.current;
    const cancelled = () => !alive.current || scanEpoch.current !== token;
    let count = 0, matches = 0, unavailable = 0;
    setChecking(true); setError(null); setScanMessage('Checking available activities…');
    try {
      const result = await scanRouteActivities({ cursor, cancelled, read: value => refreshRouteRecords(courseId, value, accountId), progress: page => {
        count += page.processed; matches += page.matched; unavailable += page.unavailable;
        setScanMessage(`Checked ${count} activities · ${matches} matches${unavailable ? ` · ${unavailable} unavailable` : ''}`);
        setCursor(page.next_cursor);
      } });
      if (cancelled()) return;
      setCursor(result.cursor);
      const ending = result.reason === 'complete' ? 'Available history checked.' : result.reason === 'unavailable' ? 'Some activity data is unavailable. Those activities have not been counted.' : result.reason === 'limit' ? 'More activities remain. Continue when ready.' : 'The check could not advance. Try again later.';
      setScanMessage(`${ending} Checked ${count} activities · ${matches} matches.`);
      await reload();
    } catch (reason) {
      if (cancelled()) return;
      if (reason instanceof SignedOutError) onSignedOut(reason); else setError('The check stopped before finishing. Saved results are kept; try checking again.');
    } finally { if (!cancelled()) { checkingRef.current = false; setChecking(false); } }
  }
  function stop() { scanEpoch.current++; checkingRef.current = false; setChecking(false); setScanMessage('Check stopped. Results already saved are kept.'); }
  if (!detail) return <main className="route-records-page"><a href="#routes">← Routes</a><p role={error ? 'alert' : 'status'}>{error ?? 'Loading segment…'}</p></main>;
  const { course, attempts, best } = detail;
  const groupOptions = [...groups];
  for (const pub of detail.publications) if (!groupOptions.some(g => g.id === pub.group_id)) groupOptions.push({ id: pub.group_id, name: pub.group_name });
  const disabled = busy || checking;
  return <main className="route-records-page">
    <a href="#routes">← Routes</a>
    <div className="course-heading"><div><h1>{course.name}</h1><p className="muted">{routeDistance(course.distance_m, miles)} · {course.sport === 'run' ? 'Run' : 'Ride'} · {course.kind === 'loop' ? 'Full loop' : 'Section'} · One direction</p></div></div>
    {error && <p className="problem" role="alert">{error}</p>}
    <div className="course-detail-grid">
      <div className="course-canvas"><RouteCourseMap source={course.points} selected={course.points} loop={course.kind === 'loop'} start={course.points[0]!} finish={course.points[course.points.length - 1]!} /><p className="course-map-caption">{course.kind === 'loop' ? 'One full lap from S/F, following the arrow.' : 'From S to F, following the arrow.'}</p></div>
      <section className="course-best" aria-label="Your best recorded time"><p className="lede">Your best recorded time</p><p className="course-best-time">{best ? routeTime(best.elapsed_ms) : '—'}</p><p>{best ? `Recorded ${best.date}` : 'No matching attempts yet.'}</p><BestAttemptControls best={best} exclusions={bestExclusions} disabled={disabled} onChange={changeAttempt} /><p className="muted">From available imported history. Check activities to find completed attempts, including repeated laps.</p><div className="course-actions"><button className="primary" disabled={disabled} onClick={() => void check()}>{checking ? 'Checking…' : cursor ? 'Check remaining activities' : 'Check activities'}</button>{checking && <button onClick={stop}>Stop checking</button>}</div>{scanMessage && <p role="status">{scanMessage}</p>}{detail.checked_at && <p className="muted">Last checked {new Date(detail.checked_at).toLocaleString()}</p>}</section>
    </div>
    <section className="course-panel" aria-labelledby="route-attempts-title"><h2 id="route-attempts-title">Your attempts</h2>
      {detail.attempts_truncated && <p className="muted">Showing your 100 fastest attempts. Your best recorded time includes all eligible saved attempts.</p>}
      {attempts.length === 0 ? <p className="muted">Check your activities to find recorded attempts on this segment.</p> : <div className="course-table-scroll"><table className="course-table"><thead><tr><th>Date</th><th>Elapsed time</th><th>Record</th></tr></thead><tbody>{attempts.map(attempt => <tr key={attempt.id}><td>{attempt.date}</td><td><strong>{routeTime(attempt.elapsed_ms)}</strong>{attempt.excluded && <span className="muted"> · Excluded</span>}</td><td><button disabled={disabled} onClick={() => changeAttempt(attempt, !attempt.excluded)}>{attempt.excluded ? 'Include attempt' : 'Exclude attempt'}</button></td></tr>)}</tbody></table></div>}
    </section>
    <section className="course-panel" aria-labelledby="route-groups-title"><h2 id="route-groups-title">Private group board</h2><p>Share this segment’s selected shape with a group. Each member chooses whether to share their times; their full activity routes stay private.</p>
      {groupOptions.length ? <label className="course-field">Group<select disabled={disabled} value={groupId} onChange={event => setGroupId(event.target.value)}><option value="">Choose a group</option>{groupOptions.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label> : <p className="muted">Join a private group to compare times.</p>}
      {groupId && !publication && course.is_owner && <><p>Only the highlighted segment will be published to this group. Publishing does not share anyone’s results automatically.</p><button disabled={disabled} onClick={() => void action(() => publishRouteRecord(courseId, groupId, true, accountId))}>Share segment with group</button></>}
      {publication && <>
        <fieldset className="course-participation" disabled={disabled}><legend>Your results in {publication.group_name}</legend><p>{publication.participation?.enabled ? 'You are sharing matching times with this group.' : 'Your times are private until you opt in.'}</p><label><input type="checkbox" checked={history} onChange={event => setHistory(event.target.checked)} /> Include my previous activities</label>
          {publication.participation?.enabled ? <div className="course-actions"><button disabled={history === publication.participation.include_history} onClick={() => void action(() => participateInRoute(courseId, groupId, true, history, accountId))}>Update history sharing</button><button onClick={() => void action(() => participateInRoute(courseId, groupId, false, history, accountId))}>Stop sharing my times</button></div> : <button onClick={() => void action(() => participateInRoute(courseId, groupId, true, history, accountId))}>Share my times with this group</button>}
          <p className="muted">Without previous activities, only activities recorded after you opt in qualify. Connected provider and health-sharing restrictions still apply.</p>
        </fieldset>
        {boardError ? <p role="alert">{boardError}</p> : board === null ? <p role="status">Loading group board…</p> : board.entries.length === 0 ? <p className="muted">No shared matching times yet. Members can opt in and check their own activities.</p> : <div className="course-table-scroll"><table className="course-table"><caption>Best recorded time per participating member</caption><thead><tr><th>Rank</th><th>Member</th><th>Time</th><th>Date</th></tr></thead><tbody>{board.entries.map(entry => <tr key={entry.user_id}><td>{entry.rank}</td><td>{entry.display_name ?? 'Member'}{entry.user_id === accountId ? ' (you)' : ''}</td><td>{routeTime(entry.elapsed_ms)}</td><td>{entry.date}</td></tr>)}</tbody></table></div>}
        {course.is_owner && <button className="ghost" disabled={disabled} onClick={() => void action(() => publishRouteRecord(courseId, groupId, false, accountId))}>Stop sharing segment with this group</button>}
      </>}
    </section>
    <RouteMethodology />
    {course.is_owner && <section className="course-delete">{deleting ? <><p>Delete this segment and remove its group boards?</p><div className="course-actions"><button disabled={disabled} onClick={() => setDeleting(false)}>Keep segment</button><button disabled={disabled} className="ghost danger" onClick={() => void action(async () => { await deleteRouteRecord(courseId, accountId); if (alive.current) window.location.hash = '#routes'; })}>Delete segment</button></div></> : <button className="ghost danger" disabled={disabled} onClick={() => setDeleting(true)}>Delete segment…</button>}</section>}
  </main>;
}

interface BestTimeExclusion { attempt: RouteAttempt; confirmed: boolean }

/** Apply only the acknowledged same-evidence row while a fresh detail loads. */
export function applyAttemptCorrection(detail: RouteRecordDetail, attempt: RouteAttempt): RouteRecordDetail {
  const same = (current: RouteAttempt) => current.id === attempt.id && current.evidence_hash === attempt.evidence_hash;
  return { ...detail, attempts: detail.attempts.map(current => same(current) ? attempt : current),
    best: detail.best && same(detail.best) ? (attempt.excluded ? null : attempt) : detail.best };
}

/** The independent best is not necessarily in the bounded history list. */
export function BestAttemptControls({ best, exclusions, disabled, onChange }: {
  best: RouteAttempt | null;
  exclusions: BestTimeExclusion[];
  disabled: boolean;
  onChange: (attempt: RouteAttempt, excluded: boolean, rememberBest?: boolean) => void;
}) {
  return <>
    {best && <div className="course-actions"><button disabled={disabled} onClick={() => onChange(best, true, true)}>Exclude this best time</button></div>}
    {exclusions.map(item => <div key={item.attempt.id}>
      <p className="muted">{item.confirmed ? (item.attempt.excluded ? 'Excluded' : 'Currently included:') : 'Exclusion requested for'} {routeTime(item.attempt.elapsed_ms)} recorded {item.attempt.date}.</p>
      <div className="course-actions"><button disabled={disabled} onClick={() => onChange(item.attempt, false)}>Undo best time exclusion</button></div>
    </div>)}
  </>;
}

export function RouteMethodology() {
  return <details className="course-methodology"><summary>How segment records work</summary><p>A timed attempt follows the saved route, in the shown direction, from start to finish. A full loop returns to the same line after one complete lap. Runs and rides have separate records.</p><p>Times use recorded GPS timestamps and include stops. Tracks without real timing, missing route sections, and shortcuts cannot establish a record. GPS measurements have limited precision; these times are for training comparisons.</p><p>“Best recorded time” covers activities currently available in Tres Fort and connected providers, not a guarantee that every past activity has been imported. Check activities after syncing new history. You can exclude an incorrect attempt from your best time and group results.</p><p>Group boards show one best time per opted-in member. Publishing shares only the segment shape. Participation and previous-activity sharing are separate choices for each group; a member’s full GPS route remains private.</p></details>;
}
