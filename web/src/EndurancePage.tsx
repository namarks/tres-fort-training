import { useMemo, useState, type ReactNode } from 'react';
import type { StateResponse } from './api';
import type { Range } from './analysis';
import { dataSources } from './analysis';
import { formatActivityDistance, formatDuration, formatPace, paceEffort, type Entry } from './activity';
import { activityHref, listText, rangeText, shortDate } from './chartHelpers';
import { formatClock } from './model';
import { effortPace, runPaces } from './runParts';
import { methodologyHref } from './MethodologyPage';
import { averageHeartRates, bestEfforts, distanceFor, heartRateBands, inPeriod, overallPace, type Discipline } from './progress';

interface Props {
  entries: Entry[];
  kind: Discipline;
  state: StateResponse;
  range: Range;
  miles: boolean;
  chart: ReactNode;
}

const dated = (entry: Entry) => `${shortDate(entry.date)} ${entry.date.slice(0, 4)} · ${entry.title}`;
const speedLabel = (kind: Discipline) => kind === 'run' ? 'Pace' : 'Speed';

function summary(entries: Entry[], kind: Discipline, miles: boolean) {
  const time = entries.reduce((n, e) => n + e.seconds, 0);
  const distance = formatActivityDistance(distanceFor(entries), kind, miles);
  return [`${entries.length} ${kind}${entries.length === 1 ? '' : 's'}`, distance, time ? formatDuration(time) : null,
    overallPace(entries, kind, miles)].filter(Boolean).join(' · ');
}

export function EndurancePage({ entries, range, kind, miles, state, chart }: Props) {
  const current = inPeriod(entries, range);
  const prior = range.previous && inPeriod(entries, range.previous);
  const rates = useMemo(() => averageHeartRates(state), [state]);
  const sources = dataSources(entries, range, !!prior);
  const { longest, fastest } = bestEfforts(current);
  const bands = heartRateBands(current, rates);
  const before = heartRateBands(prior ?? [], rates);
  const limits = [...new Set([...bands.keys(), ...before.keys()])].sort((a, b) => a - b);
  const pace = (e: Entry) => {
    const effort = paceEffort(e);
    return formatPace({ kind, distance_m: effort.meters, seconds: effort.seconds }, miles);
  };
  return <>
    <div className="progress-row">
      <div className="progress-intro">
        <h2>{summary(current, kind, miles)}</h2>
        {prior && range.previous && <p>Previous period · {summary(prior, kind, miles)}<br />{rangeText(range.previous.from, range.previous.to)}</p>}
      </div>
      <nav className="an-pills progress-switch" aria-label="Distance sport">
        <a href="#analysis/running" aria-current={kind === 'run' ? 'page' : undefined}>Runs</a>
        <a href="#analysis/rides" aria-current={kind === 'ride' ? 'page' : undefined}>Rides</a>
      </nav>
    </div>
    {current.length ? chart : <p className="muted">No {kind}s logged in this period. Choose a longer range or switch sports.</p>}
    {sources.length > 0 && <p className="analysis-attribution analysis-sources">Includes sessions from {listText(sources)}.</p>}
    {longest && <section className="analysis-card progress-chart">
      <h2>Best efforts in this period</h2>
      <div className="progress-bests">
        <a href={activityHref(longest)}>
          Longest {kind}<strong>{formatActivityDistance(longest.meters, kind, miles)}</strong>
          {dated(longest)}{longest.attribution && ` · ${longest.attribution}`}
        </a>
        {fastest && pace(fastest) && <a href={activityHref(fastest)}>
          Fastest {kind} · {fastest.fastestEffort ? 'continuous stretch' : miles ? 'about a mile or more' : '1.6 km or more'}<strong>{pace(fastest)}</strong>
          {dated(fastest)}{fastest.attribution && ` · ${fastest.attribution}`}
        </a>}
      </div>
    </section>}
    {current.length >= 2 && <Comparison entries={current} state={state} kind={kind} miles={miles} rates={rates} />}
    {limits.length > 0 && <section className="analysis-card progress-chart">
      <h2>{speedLabel(kind)} at a similar heart rate</h2>
      <p className="muted">Grouped by each session’s average heart rate. Walking breaks count toward the whole session.</p>
      <div className="an-table progress-table" role="region" aria-label="Average heart rate bands" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Heart rate</th><th scope="col">{speedLabel(kind)}</th>{prior && <th scope="col">Previous</th>}<th scope="col">This period</th></tr></thead>
          <tbody>{limits.map(low => {
            const group = bands.get(low) ?? [];
            return <tr key={low}>
              <th scope="row">{low}–{low + 9} bpm</th>
              <td>{overallPace(group, kind, miles) ?? '—'}</td>
              {prior && <td>{overallPace(before.get(low) ?? [], kind, miles) ?? '—'}</td>}
              <td>{group.length > 0 ? <details><summary>{group.length} {group.length === 1 ? 'session' : 'sessions'}</summary>
                {group.map(e => <a key={e.key} href={activityHref(e)}>{dated(e)}</a>)}
              </details> : '—'}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </section>}
    <a className="progress-method" href={methodologyHref('endurance')}>How distance, heart rate and best efforts work</a>
  </>;
}

function Comparison({ entries, state, kind, miles, rates }: Omit<Props, 'range' | 'chart'> & { rates: Map<string, number> }) {
  const [chosen, setChosen] = useState<string[]>([]);
  const first = entries.find(e => e.key === chosen[0]) ?? entries[0]!;
  const second = entries.find(e => e.key === chosen[1] && e !== first) ?? entries.find(e => e !== first)!;
  const options = [first, second];
  const activities = useMemo(() => new Map(state.external_activities.map(a => [a.id, a])), [state]);
  const runningPace = (entry: Entry) => {
    const activity = activities.get(entry.id);
    const running = entry.kind === 'activity' && activity && runPaces(activity)?.running;
    return running ? effortPace(running, miles) : null;
  };
  const hasRunningPace = options.some(runningPace);
  function facts(e: Entry) {
    const activity = e.kind === 'activity' && activities.get(e.id);
    const power = activity && activity.average_watts;
    const rate = rates.get(e.key);
    return [
      ['Distance', formatActivityDistance(e.meters, kind, miles)],
      ['Time', e.seconds ? formatClock(e.seconds) : null],
      ...(hasRunningPace ? [['Running pace', runningPace(e)]] : []),
      [kind === 'run' ? 'Whole pace' : 'Speed', overallPace([e], kind, miles)],
      ['Avg. heart rate', rate ? `${Math.round(rate)} bpm` : null],
      ...(kind === 'ride' ? [['Avg. power', power ? `${power} W` : null]] : []),
      ['Load', e.load === null ? null : `${e.load}${e.loadEstimated ? ' estimated' : ''}`],
    ] as const;
  }
  return <section className="analysis-card progress-chart">
    <h2>Compare two {kind}s</h2>
    <div className="progress-pair">
      {options.map((entry, i) => <div key={i}>
        <select aria-label={`${i ? 'Second' : 'First'} ${kind}`} value={entry.key}
          onChange={event => setChosen(options.map((o, n) => n === i ? event.target.value : o.key))}>
          {entries.map((e, index) => <option key={e.key} value={e.key} disabled={e === options[1 - i]}>
            {index + 1}. {dated(e)}{e.seconds > 0 && ` · ${formatClock(e.seconds)}`}
          </option>)}
        </select>
        <dl>{facts(entry).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl>
        <a href={activityHref(entry)}>Open {entry.title} ↗</a>
        {entry.attribution && <div className="muted">{entry.attribution}</div>}
      </div>)}
    </div>
  </section>;
}
