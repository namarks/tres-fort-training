import { useEffect, useMemo, useState } from 'react';
import { fetchWhoopStatus, SignedOutError } from './api';
import type { Entry } from './activity';
import type { Range } from './analysis';
import { activityHref, rangeText, shortDate } from './chartHelpers';
import { methodologyHref } from './MethodologyPage';
import { inPeriod } from './progress';
import { average, fetchRecovery, READINGS, readingKeys, type Reading, type RecoveryDay } from './recovery';

type SignOut = (error: unknown) => void;
type Access = 'loading' | 'connected' | 'disconnected' | 'reconnect' | 'error';

/** Check on entry to Progress, again before opening personal data, and
 * after returning from a tab where the user may have disconnected. */
export function useWhoopAccess(accountId: string, open: boolean, onSignedOut: SignOut) {
  const [attempt, setAttempt] = useState(0);
  // Returning quickly to Recovery must not reuse an earlier visit’s approval.
  const key = useMemo(() => ({ accountId, open, attempt }), [accountId, open, attempt]);
  const [result, setResult] = useState<{ key: typeof key; access: Access }>();
  useEffect(() => {
    let live = true;
    fetchWhoopStatus(accountId).then(status => {
      if (typeof status?.connected !== 'boolean') throw new Error('unknown_status');
      if (live) setResult({ key, access: status.needs_reauth ? 'reconnect' : status.connected ? 'connected' : 'disconnected' });
    }).catch(error => {
      if (!live) return;
      if (error instanceof SignedOutError) onSignedOut(error);
      else setResult({ key, access: 'error' });
    });
    const onVisibility = () => { if (!document.hidden) setAttempt(n => n + 1); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => { live = false; document.removeEventListener('visibilitychange', onVisibility); };
  }, [accountId, key, onSignedOut]);
  return { access: result?.key === key ? result.access : 'loading' as const, retry: () => setAttempt(n => n + 1) };
}

export function RecoveryPage({ accountId, range, onSignedOut, entries, status }: {
  accountId: string; range: Range; onSignedOut: SignOut; entries: Entry[]; status: ReturnType<typeof useWhoopAccess>;
}) {
  const [days, setDays] = useState<RecoveryDay[] | null | undefined>();
  const from = range.previous?.from ?? range.from;
  const { to } = range;
  useEffect(() => {
    if (status.access !== 'connected') { setDays(undefined); return; }
    const controller = new AbortController();
    fetchRecovery(accountId, from, to, controller.signal)
      .then(data => { if (!controller.signal.aborted) setDays(data); })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof SignedOutError) onSignedOut(error);
        else setDays(null);
      });
    return () => controller.abort();
  }, [accountId, status.access, from, to, onSignedOut]);

  if (status.access === 'error' || (status.access === 'connected' && days === null)) {
    return <section className="analysis-card progress-row">
      <p role="alert">{status.access === 'error' ? 'Couldn’t check your WHOOP connection.' : 'Couldn’t load recovery from WHOOP.'}</p>
      <button type="button" onClick={status.retry}>Try again</button>
    </section>;
  }
  if (status.access === 'disconnected' || status.access === 'reconnect') {
    return <p><a href="#settings/connections">{status.access === 'reconnect' ? 'Reconnect' : 'Connect'} WHOOP</a> to see your recovery and sleep.</p>;
  }
  if (status.access === 'loading' || !days) return <p role="status">Loading WHOOP recovery…</p>;
  return <RecoveryReport days={days} range={range} entries={entries} />;
}

function reading(key: Reading, value: number | null) {
  if (value == null) return '—';
  switch (key) {
    case 'recovery_score': return `${Math.round(value)}%`;
    case 'sleep_ms': {
      const minutes = Math.round(value / 60_000);
      return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
    }
    case 'resting_hr': return `${Math.round(value)} bpm`;
    case 'hrv_rmssd_ms': return `${Math.round(value)} ms`;
    case 'day_strain': return value.toFixed(1);
  }
}

export function RecoveryReport({ days, range, entries }: { days: RecoveryDay[]; range: Range; entries: Entry[] }) {
  const current = inPeriod(days, range);
  const previous = range.previous && inPeriod(days, range.previous);
  const sessions = new Map<string, Entry[]>();
  for (const e of entries) sessions.set(e.date, [...(sessions.get(e.date) ?? []), e]);
  return <>
    <div className="progress-intro">
      <h2>{current.length ? 'WHOOP daily averages' : 'No WHOOP readings in this period'}</h2>
      <p>{rangeText(range.from, range.to)}{range.previous && <> compared with {rangeText(range.previous.from, range.previous.to)}</>}. <a href={methodologyHref('recovery')}>How daily readings count</a></p>
    </div>
    {(current.length > 0 || !!previous?.length) && <div className="analysis-tiles">
      {readingKeys.map(key => {
        const now = average(current, key);
        const prior = previous && average(previous, key);
        return <div className="analysis-tile" key={key}>
          <span className="analysis-tile-title">{READINGS[key]}</span>
          <strong className="analysis-tile-value">{reading(key, now.value)}</strong>
          <span className="analysis-tile-change">{now.count} {now.count === 1 ? 'day' : 'days'}</span>
          {prior && <span className="analysis-tile-change">Previous {reading(key, prior.value)} ({prior.count}d)</span>}
        </div>;
      })}
    </div>}
    {current.length > 0 && <section className="analysis-card progress-chart">
      <h2>Recovery by day</h2>
      <p className="muted">Each date is the day you woke up. Missing readings are left blank.</p>
      <div className="an-table progress-table" role="region" aria-label="Daily WHOOP readings" tabIndex={0}>
        <table><thead><tr><th scope="col">Date</th>{readingKeys.map(key => <th key={key} scope="col">{READINGS[key]}</th>)}<th scope="col">Sessions that day</th></tr></thead>
          <tbody>{current.map(d => <tr key={d.date}>
            <th scope="row">{shortDate(d.date)} {d.date.slice(0, 4)}{d.calibrating && <small> · Calibrating</small>}</th>
            {readingKeys.map(key => <td key={key}>
              {key === 'recovery_score' && d[key] != null && <meter aria-hidden="true" min={0} max={100} value={d[key]} />}
              {reading(key, d[key])}
            </td>)}
            <td>{sessions.get(d.date)?.map(e => <a key={e.key} href={activityHref(e)}>{e.title}{e.attribution && ` · ${e.attribution}`}</a>)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>}
  </>;
}
