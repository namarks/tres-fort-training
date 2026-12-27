import { useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react';
import './progress.css';
import { activityHref, dateTicks, listText, longDate, monthLabel, niceCeiling, rangeText, shortDate, useWidth } from './chartHelpers';
import { addDays } from '../../src/calendarProjection';
import type { StateResponse } from './api';
import { formatClock, localToday, prefersMiles } from './model';
import {
  buildHistory,
  findHighlights,
  HIGHLIGHT_WINDOW_DAYS,
  kindLabel,
  mondayOf,
  runPace,
  FAMILIES,
  FAMILY_LABELS,
  formatActivityDistance,
  formatDuration,
  totalSeconds,
  type Entry,
  type Family,
} from './activity';
import {
  buckets as bucketsFor,
  consistency,
  distanceKind,
  earliestDate,
  FATIGUE_DAYS,
  FITNESS_DAYS,
  fitnessSeries,
  formLabel,
  groupsFor,
  dataSources,
  loadSources,
  percentChange,
  RANGE_KEYS,
  RANGE_NAMES,
  rangeFor,
  seriesIn,
  totalsFor,
  type Bucket,
  type FitnessDay,
  type Group,
  type Range,
  type RangeKey,
  type Totals,
} from './analysis';
import { Methodology, methodologyHref, type MethodSection } from './MethodologyPage';
import { EventPage } from './EventPage';
import type { Catalog, Write } from './WorkoutEditor';
import { StrengthPage } from './StrengthPage';
import { EndurancePage } from './EndurancePage';
import { RecordsPage } from './RecordsPage';
import { RecoveryPage, useWhoopAccess } from './RecoveryPage';
import { distanceFor } from './progress';

const KIND_DISTANCE: Record<string, string> = {
  run: 'Run distance', ride: 'Ride distance', swim: 'Swim distance', walk: 'Walk distance', hike: 'Hike distance',
};

/** "0.0 mi", or "0 yd" for swims: the distance tile's unit with nothing in it. */
function noDistance(kind: string, miles: boolean): string {
  if (kind === 'swim') return miles ? '0 yd' : '0 m';
  return miles ? '0.0 mi' : '0.0 km';
}

export { activityHref };

/**
 * The Analysis section. Overview is its first page: everything the member
 * trained over a chosen range, beside the range before it. Event follows the
 * member's goal event; Methodology explains every figure.
 */
export type AnalysisPageKey = 'overview' | 'load' | 'strength' | 'running' | 'rides' | 'records' | 'recovery' | 'event' | 'methodology';

export function AnalysisPage({ state, page, section, write, busy, catalog, retryCatalog, accountId, onSignedOut }: {
  accountId: string;
  onSignedOut: (error: unknown) => void;
  state: StateResponse;
  page: AnalysisPageKey;
  section: MethodSection | null;
  write: Write;
  busy: boolean;
  catalog: Catalog;
  retryCatalog: () => void;
}) {
  const today = useMemo(() => localToday(), []);
  const miles = useMemo(() => prefersMiles(), []);
  const entries = useMemo(() => buildHistory(state, today, miles), [state, today, miles]);
  const [rangeKey, setRangeKey] = useState<RangeKey>(() => storedRange() ?? '12w');
  const [compare, setCompare] = useState(true);
  const range = useMemo(() => rangeFor(rangeKey, today, earliestDate(entries)), [rangeKey, today, entries]);
  const comparing = compare && range.previous !== null;
  const reportRange = useMemo(() => comparing ? range : { ...range, previous: null }, [range, comparing]);
  const whoop = useWhoopAccess(accountId, page === 'recovery', onSignedOut);
  const distancePage = page === 'running' || page === 'rides';
  const metrics = distancePage || page === 'records' || (page === 'recovery' && whoop.access === 'connected');
  const sport = page === 'rides' ? 'ride' : 'run';
  const sportEntries = useMemo(() => distancePage ? entries.filter(e => e.category === (sport === 'ride' ? 'rides' : 'runs')) : [],
    [entries, distancePage, sport]);
  const sportWeeks = useMemo(() => distancePage && bucketsFor(sportEntries, range), [distancePage, sportEntries, range]);

  function chooseRange(key: RangeKey) {
    setRangeKey(key);
    try { localStorage.setItem(RANGE_STORAGE, key); } catch { /* private window: keep it for this visit only */ }
  }

  return (
    <main className="training-frame analysis-main progress-page">
      <div className="progress-row">
        <h1>Progress</h1>
        {(page === 'overview' || page === 'load' || metrics) && <div className="progress-row">
          {metrics && range.previous && <label className="compare-toggle">
            <input type="checkbox" checked={comparing} onChange={e => setCompare(e.target.checked)} />
            Compare periods
          </label>}
          <select aria-label="Time period" value={rangeKey} onChange={e => chooseRange(e.target.value as RangeKey)}>
            {RANGE_KEYS.map(key => <option key={key} value={key}>{key === 'all' ? 'All time' : RANGE_NAMES[key]}</option>)}
          </select>
        </div>}
      </div>
      <nav className="plan-tabs" aria-label="Progress">
        <a href="#analysis" aria-current={page === 'overview' ? 'page' : undefined}>Overview</a>
        <a href="#analysis/strength" aria-current={page === 'strength' ? 'page' : undefined}>Strength</a>
        <a href="#analysis/running" aria-current={distancePage ? 'page' : undefined}>Running and rides</a>
        <a href="#analysis/load" aria-current={page === 'load' ? 'page' : undefined}>Training load</a>
        {whoop.access === 'connected' && <a href="#analysis/recovery" aria-current={page === 'recovery' ? 'page' : undefined}>Recovery</a>}
        <a href="#analysis/records" aria-current={page === 'records' ? 'page' : undefined}>Records</a>
        <a href="#analysis/event" aria-current={page === 'event' ? 'page' : undefined}>Event</a>
      </nav>
      {page === 'strength' ? <StrengthPage state={state} catalog={catalog} retryCatalog={retryCatalog} today={today} />
        : page === 'methodology' ? <Methodology section={section} />
        : page === 'event' ? <EventPage state={state} entries={entries} today={today} miles={miles} write={write} busy={busy} />
        : page === 'recovery' ? <RecoveryPage key={JSON.stringify(reportRange)} status={whoop}
            accountId={accountId} range={reportRange} onSignedOut={onSignedOut} entries={entries} />
        : page === 'records' ? <RecordsPage state={state} catalog={catalog} retryCatalog={retryCatalog} entries={entries}
            range={reportRange} miles={miles} />
        : sportWeeks ? <EndurancePage key={sport} entries={sportEntries} state={state} range={reportRange} miles={miles}
            kind={sport} chart={<PeriodChart key={range.key} series={sportWeeks} range={range} load={false} distance={miles ? 'mi' : 'km'} />} />
        : entries.length === 0 ? (
          <section className="analysis-card">
            <h2>No sessions logged yet</h2>
            <p className="muted">Finish a workout in the iPhone app or <a href="#settings/connections">connect a source</a> to see your training here.</p>
          </section>
        ) : (
          <Overview state={state} entries={entries} range={range} load={page === 'load'} catalog={catalog}
            comparing={page === 'overview' && comparing} onCompare={setCompare} miles={miles} />
        )}
    </main>
  );
}

const RANGE_STORAGE = 'tf.analysis.range';

function storedRange(): RangeKey | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = localStorage.getItem(RANGE_STORAGE);
    return RANGE_KEYS.includes(value as RangeKey) ? (value as RangeKey) : null;
  } catch {
    return null;
  }
}

function Overview({ state, entries, range, comparing, onCompare, miles, load, catalog }: {
  state: StateResponse;
  entries: Entry[];
  range: Range;
  comparing: boolean;
  onCompare: (value: boolean) => void;
  miles: boolean;
  load: boolean;
  catalog: Catalog;
}) {
  const current = useMemo(() => totalsFor(entries, state.sets, range.from, range.to), [entries, state.sets, range]);
  const previous = useMemo(
    () => (comparing && range.previous ? totalsFor(entries, state.sets, range.previous.from, range.previous.to) : null),
    [entries, state.sets, range, comparing],
  );
  const counted = useMemo(() => dataSources(entries, range, comparing), [entries, range, comparing]);
  const weekly = useMemo(() => bucketsFor(entries, range), [entries, range]);
  const duration = current.seconds ? formatDuration(current.seconds) : null;
  const delta = previous && current.seconds && previous.seconds ? current.seconds - previous.seconds : null;
  const sessions = sessionCount(current.sessions);
  return <>
    <div className="progress-row">
      <div className="progress-intro" aria-live="polite">
        {load ? <>
          <h2>{current.sessions ? `Training load is available for ${current.scored} of ${sessions}.` : 'No sessions logged in this period.'}</h2>
          <p>{current.load === null ? 'Only sessions with a score count toward training load.'
            : <>Total training load was {current.load.toLocaleString('en-US')}. {estimatedNote(current)}</>} <a href={methodologyHref('load')}>How load works</a></p>
        </> : <>
          <h2>{consistency(weekly)}</h2>
          <p>{current.sessions ? <>
            You logged {duration ? `${duration} across ` : ''}{sessions}{range.key !== 'all' && ` in the last ${RANGE_NAMES[range.key]}`}.
            {delta !== null && Math.abs(delta) >= 60 && ` That’s ${formatDuration(Math.abs(delta))} ${delta > 0 ? 'more' : 'less'} than the previous ${RANGE_NAMES[range.key]}.`}
            {!duration && ' No durations were recorded.'}
          </> : 'Choose a longer period to see older sessions.'}</p>
        </>}
      </div>
      {!load && range.previous && <label className="compare-toggle">
        <input type="checkbox" checked={comparing} onChange={e => onCompare(e.target.checked)} />
        Compare periods
      </label>}
    </div>

    {current.sessions > 0 && (!load || current.scored > 0) &&
      <PeriodChart key={range.key} series={weekly} range={range} load={load} />}
    {counted.length > 0 && <p className="analysis-attribution analysis-sources">Includes sessions from {listText(counted)}.</p>}
    {load ? <Fitness entries={entries} range={range} miles={miles} /> :
      <div className="progress-extras">
        <TotalsTable current={current} previous={previous} miles={miles} range={range} groups={groupsFor(entries, state, range)} />
        <Highlights entries={entries} state={state} catalog={catalog} today={range.to} miles={miles} />
        <details>
          <summary>How these numbers work</summary>
          <p>Weeks start on Monday. Each week with a logged session counts toward a streak. Training time includes only recorded durations. Comparisons end on the same weekday in each period. <a href={methodologyHref()}>See all calculations</a></p>
        </details>
      </div>}
  </>;
}

const sessionCount = (count: number) => `${count} ${count === 1 ? 'session' : 'sessions'}`;

function Highlights({ entries, state, catalog, today, miles }: {
  entries: Entry[]; state: StateResponse; catalog: Catalog; today: string; miles: boolean;
}) {
  const exercises = useMemo(() => {
    const names = new Map<string, { name: string; modality: string }>();
    for (const workout of state.plan?.workouts ?? []) {
      for (const slot of workout.exercises) names.set(slot.exercise_id, { name: slot.exercise_name, modality: slot.exercise_modality });
    }
    if (catalog.kind === 'ready') for (const exercise of catalog.exercises) names.set(exercise.id, exercise);
    return names;
  }, [catalog, state.plan]);
  const { fastestRun, longestRun, newBest } = useMemo(() => findHighlights(
    entries, state.sets ?? [], new Map(entries.filter(e => e.kind === 'workout' && !e.inProgress).map(e => [e.id, e.date])),
    today, id => exercises.has(id) && exercises.get(id)?.modality !== 'timed',
  ), [entries, state.sets, today, exercises]);
  const lift = newBest && entries.find(e => e.key === `workout:${newBest.sessionId}`);
  if (!fastestRun && !longestRun && !lift) return null;
  return <details>
    <summary>Highlights from the last {HIGHLIGHT_WINDOW_DAYS} days</summary>
    <div className="progress-links">
      {fastestRun && <a href={activityHref(fastestRun.entry)}>Fastest run · {runPace(fastestRun, miles)} on {shortDate(fastestRun.entry.date)}
        {fastestRun.entry.attribution && ` · ${fastestRun.entry.attribution}`}</a>}
      {longestRun && <a href={activityHref(longestRun.entry)}>Longest run · {formatActivityDistance(longestRun.meters, 'run', miles)} on {shortDate(longestRun.entry.date)}
        {longestRun.entry.attribution && ` · ${longestRun.entry.attribution}`}</a>}
      {newBest && lift && <a href={activityHref(lift)}>New best · {exercises.get(newBest.exerciseId)?.name ?? lift.title} · {newBest.weight} {newBest.unit} × {newBest.reps} on {shortDate(lift.date)} (up from {newBest.previousWeight} {newBest.previousUnit})</a>}
    </div>
    <a href={methodologyHref('records')}>How highlights are chosen</a>
  </details>;
}

function Fitness({ entries, range, miles }: { entries: Entry[]; range: Range; miles: boolean }) {
  const series = useMemo(() => fitnessSeries(entries, range.to), [entries, range.to]);
  const shown = useMemo(() => seriesIn(series, range), [series, range]);
  const sources = useMemo(() => loadSources(entries, range), [entries, range]);
  const byDate = useMemo(() => {
    const out = new Map<string, Entry[]>();
    for (const e of entries) out.set(e.date, [...(out.get(e.date) ?? []), e]);
    return out;
  }, [entries]);
  const firstLoad = series[0]?.date ?? null;
  return (
    <section className="analysis-card" aria-labelledby="fitness-title">
      <div className="analysis-card-head">
        <h2 id="fitness-title">Fitness, fatigue and form</h2>
        {shown.length > 0 && (
          <ul className="legend" aria-label="Lines">
            <li><span className="line-swatch fitness" aria-hidden="true" />Fitness ({FITNESS_DAYS}-day)</li>
            <li><span className="line-swatch fatigue" aria-hidden="true" />Fatigue ({FATIGUE_DAYS}-day)</li>
            <li><span className="swatch load" aria-hidden="true" />Day’s load</li>
          </ul>
        )}
      </div>
      <p className="muted analysis-caption">
        Built from each session’s training load. Fitness is your average daily load over about six weeks, fatigue over about one week, and form is the gap between them. Lifting workouts have no load yet, so they aren’t in these lines.{' '}
        <a href={methodologyHref('fitness')}>How this is calculated</a>
      </p>
      {shown.length === 0 ? (
        <p className="analysis-empty">
          Fitness estimates start with the first training load above zero. Runs, rides and sports can get a load from heart rate, power or pace once you set your thresholds in the iPhone app, or from intervals.icu.
        </p>
      ) : (
        <>
          {firstLoad && firstLoad > addDays(range.from, -FITNESS_DAYS) && (
            <p className="analysis-note">Your first load is from {shortDate(firstLoad)}, so the estimate needs about six weeks to settle.</p>
          )}
          <FitnessChart key={range.key} days={shown} byDate={byDate} miles={miles} />
          {sources.length > 0 && (
            <p className="analysis-attribution">Load from {listText(sources)}.</p>
          )}
        </>
      )}
    </section>
  );
}

function TotalsTable({ current, previous, miles, range, groups }: {
  current: Totals; previous: Totals | null; miles: boolean; range: Range; groups: Group[];
}) {
  const kind = distanceKind(current, previous);
  const distance = (value: number) => kind ? formatActivityDistance(value, kind, miles) ?? noDistance(kind, miles) : '';
  const meters = (t: Totals) => kind ? t.meters.get(kind) ?? 0 : 0;
  const rows = [
    { label: 'Training time', read: (t: Totals) => t.seconds, format: formatDuration, delta: signedDuration },
    { label: 'Sessions', read: (t: Totals) => t.sessions },
    ...(kind ? [{ label: KIND_DISTANCE[kind]!, read: meters, format: distance, delta: (n: number) => signedDistance(n, kind, miles) }] : []),
    { label: 'Working sets', read: (t: Totals) => t.workingSets },
    { label: 'Training load', read: (t: Totals) => t.load },
  ];
  let summary = 'View all totals';
  if (previous) {
    const diff = current.sessions - previous.sessions;
    const distanceDiff = meters(current) - meters(previous);
    const count = Math.abs(diff);
    const sessions = diff ? `${count} ${diff > 0 ? 'more' : 'fewer'} ${count === 1 ? 'session' : 'sessions'}` : 'The same number of sessions';
    const sports: Record<string, string> = { ride: 'on the bike', run: 'running', swim: 'swimming', walk: 'walking', hike: 'hiking' };
    const distanceText = distance(Math.abs(distanceDiff));
    summary = kind && distanceDiff && distanceText !== noDistance(kind, miles)
      ? `${distanceText} ${distanceDiff > 0 ? 'more' : 'less'} ${sports[kind]} and ${sessions.toLowerCase()} overall`
      : `${sessions} compared with the previous ${RANGE_NAMES[range.key]}`;
  }
  return <details>
    <summary>{summary}</summary>
    <div className="an-table">
      <table>
        <thead><tr><th scope="col">Metric</th><th scope="col">{rangeText(range.from, range.to)}</th>
          {previous && range.previous && <><th scope="col">{rangeText(range.previous.from, range.previous.to)}</th><th scope="col">Change</th></>}
        </tr></thead>
        <tbody>{rows.map(({ label, read, format = (n: number) => n.toLocaleString('en-US'), delta = signed }) => {
          const value = read(current), before = previous ? read(previous) : null;
          const pct = value !== null && before !== null ? percentChange(value, before) : null;
          return <tr key={label}>
            <th scope="row">{label}</th><td>{value === null ? '—' : format(value)}</td>
            {previous && <><td>{before === null ? '—' : format(before)}</td>
              <td>{value === null || before === null ? '—' : <>{delta(value - before)}{pct && pct !== 'same' && ` (${pct})`}</>}</td></>}
          </tr>;
        })}</tbody>
      </table>
    </div>
    <p className="muted">Load includes {sessionCount(current.scored)}{previous && ` (${previous.scored} before)`}. {estimatedNote(current)}
      {previous?.estimated ? ` The earlier period includes ${previous.estimated} effort-based ${previous.estimated === 1 ? 'estimate' : 'estimates'}.` : ''} <a href="#analysis/load">Explore training load</a></p>
    <div className="analysis-card-head">
      <h3>Where the time went</h3>
      {previous && <span className="muted analysis-key"><span className="prev-mark" aria-hidden="true" /> Previous period</span>}
    </div>
    <GroupBars groups={groups} comparing={!!previous} />
  </details>;
}

function estimatedNote(totals: Totals): string {
  if (!totals.estimated) return '';
  return `${sessionCount(totals.estimated)} ${totals.estimated === 1 ? 'was' : 'were'} estimated from effort ratings.`;
}

const signed = (n: number) => (n > 0 ? `+${n.toLocaleString('en-US')}` : n < 0 ? `−${Math.abs(n).toLocaleString('en-US')}` : '±0');
const signedDuration = (s: number) => (Math.abs(s) < 60 ? '±0m' : `${s > 0 ? '+' : '−'}${formatDuration(Math.abs(s))}`);
function signedDistance(meters: number, kind: string, miles: boolean): string {
  const text = formatActivityDistance(Math.abs(meters), kind, miles);
  if (!text || text.startsWith('0.0 ') || text.startsWith('0 ')) return `±0 ${noDistance(kind, miles).split(' ')[1]}`;
  return `${meters > 0 ? '+' : '−'}${text}`;
}

// ---- fitness chart --------------------------------------------------------

const CHART_LEFT = 40;
const CHART_RIGHT = 96;

function FitnessChart({ days, byDate, miles }: { days: FitnessDay[]; byDate: Map<string, Entry[]>; miles: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const shownIndex = active ?? null;
  const W = Math.max(width, 320);
  const H = 240;
  const FORM_H = 110;
  const top = 10;
  const bottom = 24;
  const plotW = W - CHART_LEFT - CHART_RIGHT;
  const highest = Math.max(...days.map((d) => Math.max(d.load, d.fitness, d.fatigue)), 10);
  const step = niceCeiling(highest / 4);
  const ceiling = step * Math.ceil(highest / step);
  const steps = Array.from({ length: Math.round(ceiling / step) + 1 }, (_, k) => k);
  const x = (i: number) => CHART_LEFT + (days.length === 1 ? plotW / 2 : (plotW * i) / (days.length - 1));
  const y = (v: number) => top + (H - top - bottom) * (1 - v / ceiling);
  const formLimit = niceCeiling(Math.max(20, ...days.map((d) => Math.abs(d.form))));
  const fy = (v: number) => 12 + (FORM_H - 22) * (1 - (v + formLimit) / (2 * formLimit));
  const barW = Math.max(1.5, Math.min(6, plotW / days.length - 1));
  const path = (pick: (d: FitnessDay) => number, scale: (v: number) => number) =>
    days.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${scale(pick(d)).toFixed(1)}`).join('');
  const last = days[days.length - 1]!;
  const ticks = dateTicks(days.map((d) => d.date), Math.max(2, Math.floor(plotW / 110)));
  // Line-end labels must not overlap.
  let fitY = y(last.fitness) + 4;
  let fatY = y(last.fatigue) + 4;
  if (Math.abs(fitY - fatY) < 14) {
    if (fitY <= fatY) fatY = fitY + 14; else fitY = fatY + 14;
  }

  function indexAt(event: MouseEvent<SVGElement>) {
    const box = (event.currentTarget as SVGElement).getBoundingClientRect();
    const px = event.clientX - box.left;
    const i = Math.round(((px - CHART_LEFT) / plotW) * (days.length - 1));
    return Math.min(days.length - 1, Math.max(0, i));
  }
  function onKey(event: KeyboardEvent) {
    const from = active ?? days.length - 1;
    if (event.key === 'ArrowLeft') { setActive(Math.max(0, from - 1)); event.preventDefault(); }
    else if (event.key === 'ArrowRight') { setActive(Math.min(days.length - 1, from + 1)); event.preventDefault(); }
    else if (event.key === 'Home') { setActive(0); event.preventDefault(); }
    else if (event.key === 'End') { setActive(days.length - 1); event.preventDefault(); }
    else if (event.key === 'Enter' && active !== null) setPinned((p) => !p);
    else if (event.key === 'Escape') { setActive(null); setPinned(false); }
  }

  const day = shownIndex !== null ? days[shownIndex] : null;
  const sessions = day ? (byDate.get(day.date) ?? []) : [];
  const anchor = shownIndex === null ? 0 : x(shownIndex);
  const tipLeft = Math.max(0, anchor > W - 260 ? anchor - 250 : anchor + 14);

  return (
    <div className="an-chart" ref={ref}>
      <svg width={W} height={H} role="img" tabIndex={0} onKeyDown={onKey}
        aria-label={`Fitness ${Math.round(last.fitness)}, fatigue ${Math.round(last.fatigue)}, form ${Math.round(last.form)} (${formLabel(last.form)}) on ${shortDate(last.date)}. Use the left and right arrow keys to read each day.`}
        onPointerMove={(e) => { if (!pinned) setActive(indexAt(e)); }}
        onPointerLeave={() => { if (!pinned) setActive(null); }}
        onClick={(e) => { const i = indexAt(e); if (pinned && i === active) setPinned(false); else { setActive(i); setPinned(true); } }}>
        {steps.map((k) => (
          <g key={k}>
            <line className="grid-line" x1={CHART_LEFT} x2={W - CHART_RIGHT} y1={y(step * k)} y2={y(step * k)} />
            <text className="axis" x={CHART_LEFT - 8} y={y(step * k) + 4} textAnchor="end">{Math.round(step * k)}</text>
          </g>
        ))}
        {days.map((d, i) => d.load > 0 ? (
          <rect key={d.date} className="load-bar" x={x(i) - barW / 2} y={y(d.load)} width={barW} height={Math.max(1, y(0) - y(d.load))} rx={Math.min(2, barW / 2)} />
        ) : null)}
        <path className="line-fitness" d={path((d) => d.fitness, y)} />
        <path className="line-fatigue" d={path((d) => d.fatigue, y)} />
        <text className="end-label" x={W - CHART_RIGHT + 8} y={fitY}>Fitness {Math.round(last.fitness)}</text>
        <text className="end-label" x={W - CHART_RIGHT + 8} y={fatY}>Fatigue {Math.round(last.fatigue)}</text>
        {ticks.map((i) => <text key={i} className="axis" x={x(i)} y={H - 6} textAnchor="middle">{shortDate(days[i]!.date)}</text>)}
        {shownIndex !== null && day && (
          <g aria-hidden="true">
            <line className="crosshair" x1={x(shownIndex)} x2={x(shownIndex)} y1={top} y2={H - bottom} />
            <circle className="dot-fitness" cx={x(shownIndex)} cy={y(day.fitness)} r={5} />
            <circle className="dot-fatigue" cx={x(shownIndex)} cy={y(day.fatigue)} r={5} />
          </g>
        )}
      </svg>
      <svg width={W} height={FORM_H} aria-hidden="true" className="form-chart"
        onPointerMove={(e) => { if (!pinned) setActive(indexAt(e)); }}
        onPointerLeave={() => { if (!pinned) setActive(null); }}>
        <rect className="band-fresh" x={CHART_LEFT} y={fy(formLimit)} width={plotW} height={fy(5) - fy(formLimit)} />
        <rect className="band-building" x={CHART_LEFT} y={fy(-10)} width={plotW} height={fy(-formLimit) - fy(-10)} />
        <line className="zero-line" x1={CHART_LEFT} x2={W - CHART_RIGHT} y1={fy(0)} y2={fy(0)} />
        {[-formLimit / 2, 0, formLimit / 2].map((v) => <text key={v} className="axis" x={CHART_LEFT - 8} y={fy(v) + 4} textAnchor="end">{Math.round(v)}</text>)}
        <text className="axis strong" x={CHART_LEFT + 6} y={10}>FORM</text>
        <path className="line-form" d={path((d) => d.form, fy)} />
        <text className="end-label" x={W - CHART_RIGHT + 8} y={fy(formLimit / 2) + 4}>Fresh</text>
        <text className="end-label" x={W - CHART_RIGHT + 8} y={fy(-formLimit / 2) + 4}>Building</text>
        {shownIndex !== null && <line className="crosshair" x1={x(shownIndex)} x2={x(shownIndex)} y1={4} y2={FORM_H - 4} />}
      </svg>
      {day && (
        <div className={`an-tip${pinned ? ' pinned' : ''}`} style={{ left: tipLeft, top: 12 }} role={pinned ? 'dialog' : undefined} aria-label={pinned ? longDate(day.date) : undefined}>
          <div className="an-tip-when">{longDate(day.date)}</div>
          <div className="an-tip-row"><span>Fitness</span><span>{Math.round(day.fitness)}</span></div>
          <div className="an-tip-row"><span>Fatigue</span><span>{Math.round(day.fatigue)}</span></div>
          <div className="an-tip-row"><span>Form</span><span>{Math.round(day.form)} · {formLabel(day.form)}</span></div>
          {sessions.length > 0 ? (
            <ul className="an-tip-sessions">
              {sessions.map((s) => (
                <li key={s.key}>
                  {pinned ? <a href={activityHref(s)}>{s.title}{!!s.slot && ` · ${kindLabel(s)}`}</a> : s.title}
                  <span className="muted">{sessionFacts(s, miles)}</span>
                  {s.attribution && <span className="muted an-tip-source">{s.attribution}</span>}
                </li>
              ))}
            </ul>
          ) : <p className="muted an-tip-none">No sessions</p>}
          {!pinned && sessions.length > 0 && <p className="muted an-tip-hint">Click to open a session</p>}
        </div>
      )}
      <details className="an-table">
        <summary>Show as a table</summary>
        <table>
          <thead><tr><th scope="col">Week of</th><th scope="col">Load</th><th scope="col">Fitness</th><th scope="col">Fatigue</th><th scope="col">Form</th></tr></thead>
          <tbody>
            {weeklyRows(days).map((row) => (
              <tr key={row.date}>
                <th scope="row">{shortDate(row.date)}</th>
                <td>{Math.round(row.load)}</td>
                <td>{Math.round(row.fitness)}</td>
                <td>{Math.round(row.fatigue)}</td>
                <td>{Math.round(row.form)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

/** The week's summed load, with fitness, fatigue and form at its last day. */
function weeklyRows(days: FitnessDay[]): FitnessDay[] {
  const rows: FitnessDay[] = [];
  // The first scored day may be midweek. Use the calendar weeks from the chart above.
  for (const day of days) {
    const week = mondayOf(day.date);
    const last = rows.at(-1);
    if (last?.date === week) rows[rows.length - 1] = { ...day, date: week, load: last.load + day.load };
    else rows.push({ ...day, date: week });
  }
  return rows;
}

function sessionFacts(entry: Entry, miles: boolean): string {
  const facts: string[] = [];
  if (entry.meters !== null && entry.activityKind) {
    const distance = formatActivityDistance(entry.meters, entry.activityKind, miles);
    if (distance) facts.push(distance);
  }
  if (entry.seconds > 0) facts.push(formatClock(entry.seconds));
  // An effort rating's load is an estimate, never shown as a measured one.
  facts.push(entry.load === null ? 'no load' : `${entry.loadEstimated ? 'estimated load' : 'load'} ${entry.load}`);
  return ` · ${facts.join(' · ')}`;
}

/** Real buttons expose each period's value and open its exact sessions, including same-day workouts. */
function PeriodChart({ series: { buckets, unit }, range, load, distance }: {
  series: ReturnType<typeof bucketsFor>; range: Range; load: boolean; distance?: 'mi' | 'km';
}) {
  // Store the selected period on this history entry so Back from a session
  // restores the drilldown without changing bookmarked URLs.
  const [index, setIndex] = useState(() => {
    const saved = typeof window !== 'undefined' && window.history.state?.progressPeriod;
    const i = saved?.range === range.key ? buckets.findIndex(b => b.start === saved.start) : -1;
    if (i >= 0) return i;
    if (distance) for (let n = buckets.length - 1; n >= 0; n--) if (buckets[n]!.sessions) return n;
    return buckets.length - 1;
  });
  function select(i: number) {
    setIndex(i);
    const progressPeriod = { range: range.key, start: buckets[i]!.start };
    window.history.replaceState({ ...window.history.state, progressPeriod }, '');
  }
  const selected = buckets[index] ?? buckets[buckets.length - 1]!;
  const [ref, width] = useWidth<HTMLDivElement>();
  const counts = !load && !buckets.some(b => distance ? distanceFor(b.entries) : totalSeconds(b.seconds) > 0);
  const showDistance = distance && !counts;
  const value = (b: Bucket) => {
    if (load) return b.load;
    if (counts) return b.sessions;
    if (!distance) return totalSeconds(b.seconds);
    const meters = distanceFor(b.entries);
    return meters === null ? null : meters / (distance === 'mi' ? 1609.344 : 1000);
  };
  const display = (n: number | null) => showDistance ? n === null ? '—' : `${Number(n.toFixed(1))} ${distance}`
    : n === null ? 'No score' : load || counts ? n.toLocaleString('en-US') : formatDuration(n);
  const label = (b: Bucket) => unit === 'week' ? `Week of ${shortDate(b.start)}` : monthLabel(b.start, true);
  const reading = (b: Bucket) => !b.sessions ? 'No sessions logged'
    : [sessionCount(b.sessions), totalSeconds(b.seconds) ? formatDuration(totalSeconds(b.seconds)) : 'Time unknown',
       showDistance && (value(b) === null ? 'Distance unknown' : display(value(b))),
       load && (b.load === null ? 'No score' : `Load ${display(b.load)}`),
       load && b.estimated > 0 && `${b.estimated} estimated from effort`].filter(Boolean).join(' · ');
  const step = showDistance ? 1 : load || counts ? 2 : 120;
  const max = Math.max(...buckets.map(b => value(b) ?? 0), step);
  const upper = Math.ceil(niceCeiling(max / step)) * step;
  const compact = width > 0 && (width - 52) / buckets.length < 32;
  const stride = Math.max(1, Math.ceil((buckets.length * 66) / Math.max(width - 52, 220)));
  const title = `${showDistance ? 'Distance' : load ? 'Training load' : counts ? 'Sessions' : 'Training time'} by ${unit}`;
  function move(event: KeyboardEvent<HTMLButtonElement>, i: number) {
    const target = event.key === 'ArrowLeft' ? i - 1 : event.key === 'ArrowRight' ? i + 1 :
      event.key === 'Home' ? 0 : event.key === 'End' ? buckets.length - 1 : null;
    if (target === null) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(target, buckets.length - 1));
    select(next);
    ref.current?.querySelectorAll('button')[next]?.focus();
  }
  return <section className="analysis-card progress-chart" aria-labelledby="period-title">
    <div className="progress-row">
      <h2 id="period-title">{title}</h2>
      <span className="muted">{rangeText(range.from, range.to)}</span>
    </div>
    <div ref={ref} className="period-bars" role="group" aria-label={`Choose a ${unit} to see the sessions. Use the left and right arrow keys.`}>
      {[upper, upper / 2, 0].map((n, i) => <div key={i} className="period-guide" style={{ top: i * 64 }} aria-hidden="true"><span>{display(n)}</span></div>)}
      {buckets.map((b, i) => {
        const amount = value(b);
        const text = `${label(b)}, ${reading(b)}`;
        return <button key={b.start} type="button" aria-pressed={b === selected} aria-label={text} title={text}
          tabIndex={b === selected ? 0 : -1} onKeyDown={e => move(e, i)} onClick={() => select(i)}>
          <span className="period-ink" style={{ height: amount ? Math.max(2, amount / upper * 128) : 0 }} />
          <span className="period-label">{(buckets.length - i - 1) % stride === 0 && (unit === 'week' ? shortDate(b.start) : monthLabel(b.start))}</span>
        </button>;
      })}
    </div>
    <div className="progress-row period-sessions" aria-live="polite">
      <div className="period-selection">
        {compact ? (
          <select aria-label={`Selected ${unit}`} value={selected.start} onChange={e => select(e.target.selectedIndex)}>
            {buckets.map(b => <option key={b.start} value={b.start}>{label(b)}</option>)}
          </select>
        ) : <h3>{label(selected)}</h3>}
        <span className="muted">{reading(selected)}</span>
      </div>
      <div className="progress-links">{selected.entries.map(entry =>
        <a key={entry.key} href={activityHref(entry)}>{entry.title}{!!entry.slot && ` · ${kindLabel(entry)}`} · {shortDate(entry.date)}
          {distance && entry.meters && ` · ${formatActivityDistance(entry.meters, entry.activityKind ?? 'run', distance === 'mi')}`}
          {entry.seconds > 0 && ` · ${formatClock(entry.seconds)}`}<span aria-hidden="true"> ↗</span></a>)}</div>
    </div>
    <details className="an-table">
      <summary>Show as a table</summary>
      <table>
        <thead><tr><th scope="col">{unit === 'week' ? 'Week of' : 'Month'}</th>
          {!load && !counts && !distance && FAMILIES.map(f => <th key={f} scope="col">{FAMILY_LABELS[f]}</th>)}
          {!counts && <th scope="col">{showDistance ? 'Distance' : load ? 'Training load' : 'Total time'}</th>}<th scope="col">Sessions</th></tr></thead>
        <tbody>
          {buckets.map(b => <tr key={b.start}>
            <th scope="row">{unit === 'week' ? shortDate(b.start) : monthLabel(b.start, true)}</th>
            {!load && !counts && !distance && FAMILIES.map(f => <td key={f}>{formatDuration(b.seconds[f] ?? 0)}</td>)}
            {!counts && <td>{display(value(b))}{load && b.estimated > 0 && ` (${b.estimated} estimated)`}</td>}
            <td>{b.sessions}</td>
          </tr>)}
        </tbody>
      </table>
    </details>
  </section>;
}

// ---- groups ---------------------------------------------------------------

function GroupBars({ groups, comparing }: { groups: Group[]; comparing: boolean }) {
  const most = Math.max(...groups.map((g) => Math.max(g.seconds, comparing ? g.previousSeconds : 0)), 1);
  if (!groups.length) return <p className="analysis-empty">Nothing in this range.</p>;
  return (
    <ul className="an-groups">
      {groups.map((g) => {
        const change = g.seconds - g.previousSeconds;
        const spoken = `${g.label}: ${formatDuration(g.seconds)} over ${g.sessions} ${g.sessions === 1 ? 'session' : 'sessions'}`
          + (comparing ? `, ${Math.abs(change) < 60 ? 'the same as' : `${formatDuration(Math.abs(change))} ${change > 0 ? 'more than' : 'less than'}`} before` : '');
        return (
          <li key={g.label} aria-label={spoken} title={spoken}>
            <span className="an-group-name">{g.label}</span>
            <span className="an-group-track" aria-hidden="true">
              <span className={`an-group-fill fam-${g.family as Family}`} style={{ width: `${(g.seconds / most) * 100}%` }} />
              {comparing && g.previousSeconds > 0 && <span className="prev-mark" style={{ left: `${(g.previousSeconds / most) * 100}%` }} />}
            </span>
            <span className="an-group-num" aria-hidden="true">
              {formatDuration(g.seconds)}
              {comparing && <small> {Math.abs(change) < 60 ? '±0m' : `${change > 0 ? '+' : '−'}${formatDuration(Math.abs(change))}`}</small>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
