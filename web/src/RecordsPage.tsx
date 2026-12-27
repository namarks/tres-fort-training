import { useMemo, useState } from 'react';
import { byMonth, formatActivityDistance, historyRecords, paceEffort, type Entry } from './activity';
import { dataSources, type Range } from './analysis';
import type { StateResponse } from './api';
import { activityHref, listText, monthLabel, rangeText, shortDate } from './chartHelpers';
import { methodologyHref } from './MethodologyPage';
import { inPeriod } from './progress';
import { effortPace } from './runParts';
import type { Catalog } from './WorkoutEditor';

export function RecordsPage({ state, entries, range, catalog, retryCatalog, miles }: {
  state: StateResponse; entries: Entry[]; range: Range; catalog: Catalog; retryCatalog: () => void; miles: boolean;
}) {
  const [filter, setFilter] = useState('all');
  const badges = useMemo(() => historyRecords(entries, state, catalog.kind === 'ready' ? catalog.exercises : null), [entries, state, catalog]);
  const records = entries.filter(e => badges.has(e.key) && (filter === 'all' ||
    (filter === 'lifting' ? e.kind === 'workout' : e.kind === 'activity')));
  const current = inPeriod(records, range);
  const total = (items: Entry[]) => items.reduce((n, e) => n + badges.get(e.key)!.length, 0);
  const count = total(current);
  const prior = range.previous && total(inPeriod(records, range.previous));
  const sources = dataSources(records, range, !!range.previous);
  return <>
    <div className="progress-row">
      <div className="progress-intro" aria-live="polite">
        <h2>{count} {count === 1 ? 'record' : 'records'} in {current.length} {current.length === 1 ? 'session' : 'sessions'}</h2>
        <p>{rangeText(range.from, range.to)}{prior !== null && range.previous && <><br />Previous period · {prior} {prior === 1 ? 'record' : 'records'} · {rangeText(range.previous.from, range.previous.to)}</>}</p>
      </div>
      <select aria-label="Filter records" value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="all">All records</option><option value="lifting">Lifting</option><option value="endurance">Endurance</option>
      </select>
    </div>
    <p className="analysis-note">Each record reflects what you had done by that day. <a href={methodologyHref('records')}>How records are counted</a></p>
    {catalog.kind === 'error' && filter !== 'endurance' && <p role="alert">Some lift names are unavailable. <button type="button" onClick={retryCatalog}>Retry exercises</button></p>}
    {!count && <p className="muted">No records here yet. Your first session sets a baseline. Try a longer range or another sport.</p>}
    {sources.length > 0 && <p className="analysis-attribution analysis-sources">Includes sessions from {listText(sources)}.</p>}
    {byMonth(current).map(month => <section className="analysis-card progress-chart" key={month.id}>
      <h2>{monthLabel(month.id + '-01', true)}</h2>
      {month.entries.map(e => <div className="record-result" key={e.key}>
        <div>
          <a href={activityHref(e)}>{shortDate(e.date)} · {e.title}{!!e.slot && ` · Workout ${e.slot + 1}`} ↗</a>
          {e.attribution && <div className="muted">{e.attribution}</div>}
        </div>
        <div>{badges.get(e.key)!.map((badge, index) => {
          const value = badge.metric === 'lift' ? null : badge.metric === 'pace'
            ? effortPace(paceEffort(e), miles) : formatActivityDistance(e.meters, e.activityKind!, miles);
          return <div key={index}>{badge.label}{value && <strong> · {value}</strong>}</div>;
        })}</div>
      </div>)}
    </section>)}
  </>;
}
