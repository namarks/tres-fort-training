import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { addDays } from '../../src/calendarProjection';
import { fetchActivityRoute, fetchActivitySwim, type StateActivity, type StateResponse } from './api';
import { isEmptySwimView, swimView, type ActivitySwimResponse } from './swimDetail';
import type { CatalogExercise } from './editing';
import { ActivityIcon } from './ActivityIcon';
import { RouteMap } from './RouteMapView';
import { drawRoute, loadMapKit, onMapKitFailure } from './mapkit';
import { ActivityCharts } from './ActivityChartsView';
import { WorkoutFeedback, type WorkoutFeedbackActions } from './WorkoutFeedbackEditor';
import { selectedRecord, workoutCorrectionHref } from './workoutRecord';
import { IPHONE_APP_URL } from './phonePlanning';
import { methodologyHref } from './MethodologyPage';
import { activityHref, shortDate } from './chartHelpers';
import { chartableActivities } from './activityCharts';
import { effortDistance, effortPace, effortText, isWalkedRun, partRows, runPaces, type RunPaces } from './runParts';
import { drawableSegments, routableActivityIds, routeOutline, type LatLon } from './routeMap';
import {
  formatClock, formatLongDate, formatMonth, LOAD_METHOD_LABELS, activityLoad, localToday, monthOf, prefersMiles, shiftMonth,
} from './model';
import {
  activityCardStats, activitySeconds, buildHistory, byMonth, byWeek, CATEGORY_LABELS, dayTitle,
  findRecords, formatActivityDistance, formatDuration, formatPace, kindLabel, loggedFacts, loggedLabel,
  mayHaveRoute, mondayOf, presentCategories, sessionSets, summarize, totalsOf, totalsText, weekRange,
  type Badge, type CardStat, type Category, type Entry,
} from './activity';
import './activityPage.css';

type ActivityProps = WorkoutFeedbackActions & {
  state: StateResponse;
  catalog: CatalogExercise[] | null;
  /** The exact record from #activity/<key>. Plain #activity is always the history list. */
  initialKey?: string | null;
};

export function ActivityPage({ state, catalog, initialKey = null, ...feedbackActions }: ActivityProps) {
  const today = useMemo(() => localToday(), []);
  const miles = useMemo(() => prefersMiles(), []);
  const entries = useMemo(() => buildHistory(state, today, miles), [state, today, miles]);
  const selected = selectedRecord(entries, initialKey);
  const months = useMemo(() => byMonth(entries), [entries]);
  const categories = useMemo(() => presentCategories(entries), [entries]);
  const [month, setMonth] = useState(() => selected ? monthOf(selected.date) : months[0]?.id);
  const [category, setCategory] = useState<Category | null>(null);
  const index = Math.max(0, months.findIndex(m => m.id === month));
  const current = months[index];
  const visible = current?.entries.filter(e => !category || e.category === category) ?? [];
  const names = useMemo(() => exerciseNames(state, catalog), [state, catalog]);
  const records = useMemo(() => {
    const modality = new Map((catalog ?? []).map(e => [e.id, e.modality]));
    return findRecords(entries, state.sets, new Map(state.sessions.map(s => [s.id, s.date])),
      id => modality.get(id) !== 'timed', id => names.get(id) ?? 'Exercise');
  }, [entries, state.sets, state.sessions, catalog, names]);
  const { streak } = useMemo(() => summarize(entries, today), [entries, today]);
  const routeCache = useMemo<RouteCache>(() => new Map(), [feedbackActions.accountId]);
  const list = useRef<HTMLElement>(null);
  const returnTo = useRef<{ key: string; scroll: number } | null>(null);

  // The hash owns selection, including browser Back. Keep the original place in the
  // list even if the member reviews other sessions before returning.
  useEffect(() => {
    const previous = returnTo.current;
    if (initialKey !== null || !previous) return;
    const row = list.current?.querySelectorAll<HTMLElement>('[data-entry]');
    Array.from(row ?? []).find(el => el.dataset.entry === previous.key)?.focus({ preventScroll: true });
    window.scrollTo(0, previous.scroll);
    returnTo.current = null;
  }, [initialKey]);

  if (initialKey !== null) {
    // A direct link can open another month while this page is already mounted.
    // Keep its review list in that month without disturbing the saved filter.
    const siblings = selected && !visible.includes(selected)
      ? months.find(m => m.id === monthOf(selected.date))?.entries ?? []
      : selected ? visible : [];
    return <RecordView selected={selected} siblings={siblings} state={state} miles={miles}
      badges={records.get(initialKey) ?? []} names={names} feedbackActions={feedbackActions} />;
  }

  const monday = mondayOf(today);
  function chooseMonth(id: string) {
    setMonth(id);
    list.current?.querySelector('select')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  return (
    <main className="training-frame activity-page" ref={list}>
      <div className="activity-spread">
        <h1>Activity</h1>
        <a className="activity-link activity-routes" href="#routes">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="6" cy="5" r="2.5" /><circle cx="18" cy="19" r="2.5" />
            <path d="M8.5 5H17a3.5 3.5 0 0 1 0 7H7a3.5 3.5 0 0 0 0 7h8.5" />
          </svg>
          Routes <Chevron />
        </a>
      </div>
      {!current ? <p className="muted">Nothing here yet. Workouts you finish, runs you record and activities you log show up here.</p> : <>
        <div className="activity-spread activity-controls">
          {categories.length > 1 && (
            <div className="activity-filters" role="group" aria-label="Activity type">
              {[null, ...categories].map(c => <button type="button" key={c ?? 'all'} aria-pressed={category === c}
                onClick={() => { setCategory(c); window.scrollTo(0, 0); }}>{c ? CATEGORY_LABELS[c] : 'All'}</button>)}
            </div>
          )}
          <select aria-label="Month" value={current.id} onChange={event => chooseMonth(event.target.value)}>
            {months.map(m => <option key={m.id} value={m.id}>{formatMonth(m.id)}</option>)}
          </select>
        </div>
        <div className="activity-log" aria-label="History" role="region">
          {byWeek(visible).map(week => (
            <section key={week.start}>
              <div className="activity-spread activity-week">
                <h2>{weekHeading(week.start, current.id, monday)}</h2>
                <span className="muted">{weekSummary(week.entries, miles)}</span>
                {week.start === monday && streak > 0 && !category && (
                  <a href="#analysis" className="activity-link">{streak}-week streak <span aria-hidden="true">↗</span></a>
                )}
              </div>
              <ul className="activity-rows">
                {week.entries.map(entry => (
                  <li key={entry.key}>
                    <a className="activity-row" href={activityHref(entry)} data-entry={entry.key}
                      onClick={event => {
                        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
                          returnTo.current = { key: entry.key, scroll: window.scrollY };
                      }}>
                      <HistoryRow entry={entry} state={state} miles={miles} badges={records.get(entry.key) ?? []} routeCache={routeCache} />
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {!visible.length && category && <div className="activity-spread activity-empty">
            <span>No {category === 'other' ? 'other activities' : CATEGORY_LABELS[category].toLowerCase()} in {formatMonth(current.id)}.</span>
            <button type="button" className="activity-link" onClick={() => setCategory(null)}>Show all activities</button>
          </div>}
        </div>
        <div className="activity-spread activity-footer">
          {months[index + 1] && <button type="button" className="activity-link" onClick={() => chooseMonth(months[index + 1]!.id)}>
            ← {formatMonth(months[index + 1]!.id)}
          </button>}
          {visible.length > 0 && <small className="muted">{formatMonth(current.id)} · {totalsText(totalsOf(visible), miles)}</small>}
          {index > 0 ? <button type="button" className="activity-link" onClick={() => chooseMonth(months[index - 1]!.id)}>
            {formatMonth(months[index - 1]!.id)} →
          </button> : <a className="activity-link" href="#analysis">View trends →</a>}
        </div>
      </>}
    </main>
  );
}

function Chevron() {
  return <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" fill="none" aria-hidden="true">
    <path d="M6 3l5 5-5 5" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

/** A week split across two months only totals the dates shown on this page. */
function weekHeading(start: string, month: string, monday: string) {
  const end = addDays(start, 6);
  if (monthOf(start) !== month) return weekRange(`${month}-01`, end);
  if (monthOf(end) !== month) return weekRange(start, addDays(`${shiftMonth(month, 1)}-01`, -1));
  if (start === monday) return 'This week';
  if (start === addDays(monday, -7)) return 'Last week';
  return `Week of ${shortDate(start)}`;
}

function weekSummary(entries: Entry[], miles: boolean) {
  const totals = totalsOf(entries);
  if (!entries.every(e => e.category === 'runs')) return totalsText(totals, miles);
  return [`${entries.length} ${entries.length === 1 ? 'run' : 'runs'}`,
    formatActivityDistance(totals.runMeters, 'run', miles),
    totals.seconds > 0 && formatDuration(totals.seconds)].filter(Boolean).join(' · ');
}

function HistoryRow({ entry, state, miles, badges, routeCache }: {
  entry: Entry; state: StateResponse; miles: boolean; badges: Badge[]; routeCache: RouteCache;
}) {
  const activity = entry.kind === 'activity' ? state.external_activities.find(a => a.id === entry.id) : undefined;
  const logged = entry.kind === 'logged' ? state.activities?.find(a => a.id === entry.id) : undefined;
  const kind = kindLabel(entry);
  const stats = activity ? activityCardStats(activity, miles) : logged ? loggedFacts(logged) : workoutStats(entry, state);
  const icon = entry.category === 'rides' ? 'ride' : entry.category === 'runs' ? 'run'
    : entry.family === 'strength' ? 'strength' : 'other';
  return <>
    <span className="activity-preview">
      <ActivityIcon kind={icon} />
      {activity && mayHaveRoute(activity) && <RouteThumb activityId={activity.id} family={entry.family} routeCache={routeCache} />}
    </span>
    <span className="activity-label">
      <strong>{entry.title}</strong>
      <span className="muted">{dayTitle(entry.date)}{entry.title !== kind && ` · ${kind}`}
        {entry.attribution && ` · ${entry.attribution}`}</span>
      {entry.inProgress && <span className="in-progress">In progress</span>}
      <Badges badges={badges} />
    </span>
    <span className="activity-stats">
      {stats.slice(0, 3).map(stat => <span key={stat.label}>
        <b>{stat.value}</b><small>{stat.label}</small>
      </span>)}
    </span>
    <Chevron />
  </>;
}

function workoutStats(entry: Entry, state: StateResponse): CardStat[] {
  const working = state.sets?.filter(set => set.session_id === entry.id && set.deleted_at === null && !set.is_warmup) ?? [];
  const stats: CardStat[] = [];
  if (entry.seconds > 0) stats.push({ label: 'Time', value: formatClock(entry.seconds) });
  stats.push({ label: 'Working sets', value: String(working.length) });
  if (working.length) stats.push({ label: 'Exercises', value: String(new Set(working.map(set => set.exercise_id)).size) });
  return stats;
}

function RecordView({ selected, siblings, ...props }: {
  selected: Entry | null; siblings: Entry[]; state: StateResponse; miles: boolean; badges: Badge[];
  names: Map<string, string>; feedbackActions: WorkoutFeedbackActions;
}) {
  const [full, setFull] = useState(false);
  const showList = siblings.length > 1 && !full;
  const heading = useRef<HTMLHeadingElement>(null);
  const active = useRef<HTMLAnchorElement>(null);
  const back = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const current = active.current;
    const rail = current?.parentElement;
    if (current && rail) {
      if (current.offsetTop < rail.scrollTop) rail.scrollTop = current.offsetTop;
      else if (current.offsetTop + current.offsetHeight > rail.scrollTop + rail.clientHeight)
        rail.scrollTop = current.offsetTop + current.offsetHeight - rail.clientHeight;
    }
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [selected?.key, full]);

  function review(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
    const target = event.target as Element;
    if (target.closest('input,select,textarea,form,[contenteditable],.route-map') || event.currentTarget.querySelector('.workout-feedback form')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (full) setFull(false);
      else back.current?.click();
    } else if (showList && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const index = siblings.findIndex(e => e.key === selected?.key);
      const next = siblings[index + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) window.location.replace(activityHref(next));
    }
  }

  return <main className="training-frame activity-page" onKeyDown={review}>
    <div className="activity-spread activity-return">
      <a href="#activity" ref={back} className="activity-link">← Activity</a>
      {selected && siblings.length > 1 && <small className="muted">{formatMonth(monthOf(selected.date))} · {siblings.length} sessions</small>}
    </div>
    <div className={showList ? 'activity-review' : 'activity-expanded'}>
      {showList && <aside>
        <nav aria-label="Sessions in this view" className="activity-index">
          {siblings.map(entry => {
            const chosen = entry.key === selected?.key;
            return <a key={entry.key} href={activityHref(entry)} ref={chosen ? active : undefined}
              aria-current={chosen ? 'page' : undefined} onClick={event => {
                if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                event.preventDefault();
                window.location.replace(activityHref(entry));
              }}>
              <span><b>{entry.title}</b><small>{dayTitle(entry.date)}{!!entry.slot && ` · ${kindLabel(entry)}`}{entry.attribution && ` · ${entry.attribution}`}</small></span>
              {entry.seconds > 0 && <span>{formatClock(entry.seconds)}</span>}
            </a>;
          })}
        </nav>
        <small className="muted">↑ ↓ Switch sessions · Esc Back</small>
      </aside>}
      <article className="activity-detail" aria-labelledby="record-title">
        <div className="activity-spread">
          <div>
            <h1 id="record-title" tabIndex={-1} ref={heading}>{selected?.title ?? 'Record unavailable'}</h1>
            {selected && <span className="muted">{formatLongDate(selected.date)}{!!selected.slot && ` · ${kindLabel(selected)}`}{selected.attribution && ` · ${selected.attribution}`}</span>}
          </div>
          {siblings.length > 1 && <button className="activity-link" type="button" onClick={() => setFull(!full)}>
            {full ? '← Session list' : 'Full record ↗'}
          </button>}
        </div>
        {selected ? <EntryRecord key={selected.key} entry={selected} {...props} /> :
          <p>This record is no longer available. Choose a session from Activity to open its exact record.</p>}
      </article>
    </div>
  </main>;
}

/** Exercise names from the catalog, else from the plan's own slots. */
function exerciseNames(state: StateResponse, catalog: CatalogExercise[] | null): Map<string, string> {
  const names = new Map<string, string>();
  for (const w of state.plan?.workouts ?? []) for (const s of w.exercises) names.set(s.exercise_id, s.exercise_name);
  for (const e of catalog ?? []) names.set(e.id, e.name);
  return names;
}

const MAX_BADGES = 1;

/** Records the session set when it happened. */
function Badges({ badges }: { badges: Badge[] }) {
  if (!badges.length) return null;
  const shown = badges.slice(0, MAX_BADGES);
  return (
    <span className="badges">
      {shown.map((b) => (
        <span key={b.label} className={`badge tier-${b.tier}`}><span aria-hidden="true">★</span> {b.label}</span>
      ))}
      {badges.length > shown.length ? <span className="badge tier-recent">+{badges.length - shown.length} more</span> : null}
    </span>
  );
}

/** Routes already fetched for cards, so scrolling back or filtering never refetches. */
type RouteCache = Map<string, Promise<LatLon[][]>>;

function cardRoute(activityId: string, routeCache: RouteCache): Promise<LatLon[][]> {
  let found = routeCache.get(activityId);
  if (!found) {
    // A missing route (404) is kept as empty; a failed request is dropped so
    // a later card can retry once the network or provider is back.
    found = fetchActivityRoute(activityId).then((r) => (r ? drawableSegments(r.route) : [])).catch(() => {
      routeCache.delete(activityId);
      return [];
    });
    routeCache.set(activityId, found);
  }
  return found;
}

const THUMB_WIDTH = 168;
const THUMB_HEIGHT = 84;

/**
 * The route on the card: fetched once the card scrolls near the screen,
 * drawn as its shape at once, then on a muted Apple Maps picture like the
 * iPhone app's cards. The map lives only while the card is near the screen,
 * so a long history never holds hundreds of maps; the shape stays when maps
 * can't load. Nothing shows for an activity without a route.
 */
function RouteThumb({ activityId, family, routeCache }: { activityId: string; family: string; routeCache: RouteCache }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [segments, setSegments] = useState<LatLon[][] | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const observer = new IntersectionObserver((seen) => {
      const last = seen[seen.length - 1];
      if (last) setNear(last.isIntersecting);
    }, { rootMargin: '400px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [activityId]);
  useEffect(() => {
    if (!near || segments !== null) return;
    let live = true;
    void cardRoute(activityId, routeCache).then((found) => { if (live) setSegments(found); });
    return () => { live = false; };
  }, [activityId, near, segments, routeCache]);
  if (segments !== null && segments.length === 0) return null;
  const paths = segments ? routeOutline(segments, THUMB_WIDTH, THUMB_HEIGHT, 14) : [];
  return (
    <span ref={ref} className={`route-thumb line-${family}${segments ? '' : ' loading'}`}>
      {paths.length > 0 && (
        <svg viewBox={`0 0 ${THUMB_WIDTH} ${THUMB_HEIGHT}`} role="img" aria-label="Route">
          {paths.map((d, i) => <path key={i} d={d} className="thumb-line" />)}
        </svg>
      )}
      {segments && segments.length > 0 && near ? <ThumbMap segments={segments} /> : null}
    </span>
  );
}

/** The route on a still, muted map over the card's shape. Removes itself
 * when MapKit can't load, leaving the shape. */
function ThumbMap({ segments }: { segments: LatLon[][] }) {
  const element = useRef<HTMLSpanElement>(null);
  const [failed, setFailed] = useState(false);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const parent = element.current;
    if (failed || !parent) return;
    let cancelled = false;
    let map: ReturnType<typeof drawRoute> | null = null;
    const stopWatching = onMapKitFailure(() => setFailed(true));
    loadMapKit()
      .then((mapkit) => {
        if (cancelled) return;
        map = drawRoute(mapkit, parent, segments, 'thumbnail');
        setDrawn(true);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
      stopWatching();
      map?.map.destroy();
    };
  }, [segments, failed]);
  if (failed) return null;
  return <span ref={element} className={`thumb-map${drawn ? ' drawn' : ''}`} aria-hidden="true" />;
}

// ---- a swim's detail ---------------------------------------------------------

/** A swim's pool, lengths, strokes, SWOLF and sets (sport-activities P4),
 * fetched when its record opens. Nothing shows when none is kept. */
function SwimRecord({ activityId, miles }: { activityId: string; miles: boolean }) {
  const [loaded, setLoaded] = useState<{ id: string; swim: ActivitySwimResponse | null } | null>(null);
  useEffect(() => {
    let live = true;
    fetchActivitySwim(activityId)
      .then((swim) => { if (live) setLoaded({ id: activityId, swim }); })
      .catch(() => { if (live) setLoaded({ id: activityId, swim: null }); });
    return () => { live = false; };
  }, [activityId]);
  const swim = loaded?.id === activityId ? loaded.swim : null;
  if (!swim) return null;
  const view = swimView(swim, miles);
  if (isEmptySwimView(view)) return null;
  return (
    <section className="run-laps swim-detail" aria-label="Swim">
      <h4>Swim{view.place ? ` · ${view.place}` : ''}</h4>
      <Facts facts={view.facts} />
      {view.strokes ? <p className="muted">{view.strokes}</p> : null}
      {view.sets.length ? (
        <ol>
          {view.sets.map((set, i) => (
            <li key={i} className="run-lap recovery">
              <div className="run-lap-title">{set.title}</div>
              <div className="run-lap-figures">{set.figures}</div>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

// ---- one session's record -------------------------------------------------

function EntryRecord({ entry, state, miles, names, badges, feedbackActions }: {
  entry: Entry;
  badges: Badge[];
  state: StateResponse;
  miles: boolean;
  names: Map<string, string>;
  feedbackActions: WorkoutFeedbackActions;
}) {
  return (
    <>
      {badges.length ? (
        <ul className="record-badges">
          {badges.map((b) => <li key={b.label} className={`badge tier-${b.tier}`}><span aria-hidden="true">★</span> {b.label}</li>)}
        </ul>
      ) : null}
      {entry.kind === 'activity' && <ActivityRecord entry={entry} state={state} miles={miles} />}
      {entry.kind === 'workout' && <WorkoutRecord entry={entry} state={state} names={names} feedbackActions={feedbackActions} />}
      {entry.kind === 'logged' && <LoggedRecord entry={entry} state={state} />}
    </>
  );
}

function Facts({ facts }: { facts: { label: string; value: string }[] }) {
  if (!facts.length) return null;
  return (
    <dl className="facts">
      {facts.map((f) => <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}
    </dl>
  );
}

function ActivityRecord({ entry, state, miles }: { entry: Entry; state: StateResponse; miles: boolean }) {
  const activity = state.external_activities.find((a) => a.id === entry.id);
  const routable = useMemo(() => routableActivityIds(state), [state]);
  const chartable = useMemo(() => chartableActivities(state), [state]);
  // A planned run's own laps say which stretches were walked.
  const [lapsOf, setLapsOf] = useState<string | null>(null);
  if (!activity) return null;
  const facts = activityFacts(activity, miles);
  const paces = runPaces(activity);
  return (
    <>
      {paces?.running
        ? <RunPace paces={paces} whole={{ seconds: activitySeconds(activity), meters: activity.distance_m ?? 0 }} miles={miles} showParts={lapsOf !== activity.id} />
        : <Facts facts={facts.slice(0, 3)} />}
      {routable.has(activity.id) ? <RouteMap activityId={activity.id} label={`Route of ${entry.title}`} miles={miles} canCreateSegment={activity.kind === 'run' || activity.kind === 'ride'} onLaps={() => setLapsOf(activity.id)} /> : null}
      <Facts facts={facts.slice(3)} />
      {activity.source === 'manual' && <>
        {activity.manual_notes && <p className="note">{activity.manual_notes}</p>}
        <p className="muted">Logged by hand in Très Fort.</p>
      </>}
      {activityLoad(activity) ? <p className="muted method-link"><a href={methodologyHref('load')}>How load is worked out</a></p> : null}
      {activity.kind === 'swim' ? <SwimRecord activityId={activity.id} miles={miles} /> : null}
      {chartable.has(activity.id) ? <ActivityCharts activityId={activity.id} kind={chartable.get(activity.id)!} miles={miles} /> : null}
    </>
  );
}

/** The top of a partly walked run (run-detail-charts P9): the pace of what
 * was run, the run's shape and parts, then the whole workout. */
function RunPace({ paces, whole, miles, showParts }: {
  paces: RunPaces; whole: { seconds: number; meters: number }; miles: boolean; showParts: boolean;
}) {
  const running = paces.running!;
  const rows = partRows(paces.parts, miles);
  return (
    <>
      <Facts facts={[
        { label: 'Running pace', value: effortPace(running, miles) ?? '–' },
        { label: 'Distance run', value: effortDistance(running.meters, miles) },
        { label: 'Time running', value: formatClock(running.seconds) },
      ]} />
      {showParts ? (
        <section className="run-laps run-parts" aria-label="Running and walking">
          <div className="run-parts-shape" aria-hidden="true">
            {rows.map((row, i) => <span key={i} className={row.kind} style={{ flexGrow: row.width, height: `${row.height * 100}%` }} />)}
          </div>
          <ol>
            {rows.map((row, i) => (
              <li key={i} className={`run-lap ${row.kind === 'run' ? 'work' : 'after'}`}>
                <div className="run-lap-title">{row.title}</div>
                <div className="run-lap-figures">{row.figures}</div>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      <p className="run-whole"><strong>Whole workout</strong> <span className="run-lap-figures">{effortText(whole, miles)}</span></p>
      <p className="muted method-link"><a href={methodologyHref('walking')}>How walking is found</a></p>
    </>
  );
}

export function activityFacts(activity: StateActivity, miles: boolean): { label: string; value: string }[] {
  const facts: { label: string; value: string }[] = [];
  const seconds = activitySeconds(activity);
  const distance = formatActivityDistance(activity.distance_m, activity.kind, miles);
  if (distance) facts.push({ label: 'Distance', value: distance });
  if (seconds > 0) facts.push({ label: 'Time', value: formatClock(seconds) });
  const pace = formatPace({ ...activity, seconds }, miles);
  if (pace) {
    const label = isWalkedRun(runPaces(activity)) ? 'Walking pace' : 'Pace';
    facts.push({ label: activity.kind === 'ride' ? 'Speed' : label, value: pace });
  }
  if (activity.average_hr) facts.push({ label: 'Avg heart rate', value: `${Math.round(activity.average_hr)} bpm` });
  if (activity.max_hr) facts.push({ label: 'Max heart rate', value: `${Math.round(activity.max_hr)} bpm` });
  if (activity.average_watts) facts.push({ label: 'Avg power', value: `${Math.round(activity.average_watts)} W` });
  if (activity.elevation_gain_m) {
    facts.push({ label: 'Climb', value: miles ? `${Math.round(activity.elevation_gain_m * 3.28084)} ft` : `${Math.round(activity.elevation_gain_m)} m` });
  }
  if (activity.calories) facts.push({ label: 'Calories', value: `${Math.round(activity.calories)} kcal` });
  const load = activityLoad(activity);
  if (load) {
    const method = load.method ? LOAD_METHOD_LABELS[load.method] : undefined;
    facts.push({ label: 'Load', value: `${Math.round(load.load)}${method ? ` (${method})` : ''}` });
  }
  if (activity.effort) facts.push({ label: 'Effort', value: `${activity.effort} of 10` });
  else if (activity.provider_effort) facts.push({ label: 'Apple Watch effort', value: `${activity.provider_effort} of 10` });
  return facts;
}

function WorkoutRecord({ entry, state, names, feedbackActions }: { entry: Entry; state: StateResponse; names: Map<string, string>; feedbackActions: WorkoutFeedbackActions }) {
  const groups = useMemo(() => sessionSets(state.sets, entry.id), [state.sets, entry.id]);
  const session = state.sessions.find((s) => s.id === entry.id);
  const correction = session ? workoutCorrectionHref(feedbackActions.accountId, session) : null;
  return (
    <>
      <Facts facts={entry.details.map((value, i) => ({ label: i === 0 ? 'Logged' : 'Time', value: i === 1 && entry.seconds ? formatClock(entry.seconds) : value }))} />
      {entry.inProgress ? <p className="in-progress">In progress</p> : null}
      {session?.status === 'completed' ? <WorkoutFeedback session={session} {...feedbackActions} />
        : session?.notes ? <p className="note">{session.notes}</p> : null}
      {correction && <section className="panel" aria-label="Correct recorded sets">
        <a href={correction}>Correct sets in iPhone app</a>
        <p className="fine">On an iPhone with Très Fort installed, this opens this completed workout for review. Sign in with the same account. On a computer, open this page on your iPhone to correct sets.</p>
        <a href={IPHONE_APP_URL} target="_blank" rel="noopener noreferrer">Get the iPhone app</a>
      </section>}
      {groups.length ? (
        <ol className="slots record-sets">
          {groups.map((group) => (
            <li key={group.exerciseId}>
              <div className="slot-name">{names.get(group.exerciseId) ?? 'Exercise'}</div>
              <ol className="set-lines">
                {group.sets.map((set, index) => (
                  <li key={set.id} className={set.warmup ? 'warmup' : ''} data-record-set={set.id}>
                    {set.text}{set.warmup ? <span className="tag">Warm-up</span> : null}
                    {session && correction && workoutCorrectionHref(feedbackActions.accountId, session, set.id) &&
                      <a className="set-correction" href={workoutCorrectionHref(feedbackActions.accountId, session, set.id)!}>Correct set {state.sets?.find(row => row.id === set.id)?.set_index ?? index + 1} in iPhone app</a>}
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      ) : <p className="muted">No sets logged.</p>}
    </>
  );
}

function LoggedRecord({ entry, state }: { entry: Entry; state: StateResponse }) {
  const row = (state.activities ?? []).find((a) => a.id === entry.id);
  if (!row) return null;
  return (
    <>
      <Facts facts={[{ label: 'Kind', value: loggedLabel(row.type) }, ...loggedFacts(row)]} />
      {row.notes ? <p className="note">{row.notes}</p> : null}
      <p className="muted">Logged by hand.</p>
    </>
  );
}
