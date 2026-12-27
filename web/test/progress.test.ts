import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalysisPage, type AnalysisPageKey } from '../src/AnalysisPage';
import { hashFor, viewFromHash } from '../src/App';
import { RecoveryReport } from '../src/RecoveryPage';
import { AccountChangedError, type StateActivity, type StateResponse } from '../src/api';
import { rangeFor } from '../src/analysis';
import { buildHistory } from '../src/activity';
import { localToday } from '../src/model';
import { averageHeartRates, bestEfforts, distanceFor, heartRateBands, inPeriod, overallPace } from '../src/progress';
import { average, fetchRecovery, type RecoveryDay } from '../src/recovery';

const today = localToday();
const range = rangeFor('4w', today, null);
function activity(id: string, fields: Partial<StateActivity> = {}): StateActivity {
  return { id, name: id, date: today, deleted_at: null, kind: 'run', average_hr: 152, source: 'fit',
    distance_m: 5000, moving_time_sec: 1500, ...fields } as StateActivity;
}
const state: StateResponse = {
  plan: null, plan_version: 0, sessions: [], sets: [], external_events: [],
  external_activities: [
    activity('early/1', { source_attribution: 'Garmin Test', start_date_local_ms: 200 }),
    activity('late/2', { distance_m: 10000, moving_time_sec: 3600, average_hr: 159.5, start_date_local_ms: 300 }),
    activity('solo ride', { kind: 'ride', distance_m: 40000, moving_time_sec: 5400, average_hr: 160 }),
    activity('old', { date: '2021-01-01', moving_time_sec: 1800, distance_m: 4300 }),
    activity('removed', { distance_m: 50000, deleted_at: 1 }),
  ],
};
const render = (page: AnalysisPageKey, input = state) => renderToStaticMarkup(createElement(AnalysisPage, {
  state: input, accountId: 'demo', onSignedOut: () => {}, page, section: null, busy: false, write: async () => false,
  catalog: { kind: 'ready', exercises: [] }, retryCatalog: () => {},
}));

describe('Progress reports', () => {
  it('routes bookmarkable reports and only advertises Recovery after a connection check', () => {
    for (const name of ['running', 'rides', 'records', 'recovery']) {
      const hash = `#analysis/${name}`;
      expect(hashFor(viewFromHash(hash))).toEqual(hash);
    }
    expect(render('overview')).not.toContain('href="#analysis/recovery"');
    expect(render('recovery')).toContain('Loading WHOOP recovery');
    expect(render('recovery')).not.toContain('WHOOP daily averages');
  });

  it('separates sport totals, links same-day sessions and attributes Garmin', () => {
    const html = render('running');
    expect(html).toContain('Distance by week');
    expect(html).toContain('2 runs');
    expect(html).toContain('Garmin Test');
    expect(html).toContain('150–159 bpm');
    expect(html).toContain('Compare two runs');
    expect(html).toContain('#activity/activity%3Aearly%2F1');
    expect(html).toContain('#activity/activity%3Alate%2F2');
    expect(html).not.toContain('solo ride');
    const ride = render('rides');
    expect(ride).toContain('1 ride');
    expect(ride).toContain('Speed at a similar heart rate');
    expect(ride).not.toContain('Compare two rides');
    expect(ride).not.toContain('Garmin Test');
  });

  it('counts badges earned now against all earlier sessions and links to the exact records', () => {
    const html = render('records');
    expect(html).toContain('3 records in 2 sessions');
    expect(html).toContain('Fastest run yet');
    expect(html).toContain('Longest run yet');
    expect(html).toContain('#activity/activity%3Aearly%2F1');
    expect(html).toContain('Garmin Test');
    expect(html).not.toContain('#activity/activity%3Aold');
    expect(html).not.toContain('removed');
    expect(render('records', { ...state, external_activities: [activity('first')] })).toContain('0 records in 0 sessions');
  });

  it('does not fill in missing distance or include unknown time in pace, and groups only matching HR samples', () => {
    const input = { ...state, external_activities: [
      ...state.external_activities, activity('untimed', { moving_time_sec: null, distance_m: 42000 }),
      activity('unmeasured', { distance_m: null }), activity('no strap', { average_hr: null }),
    ] };
    const runs = inPeriod(buildHistory(input, today, false), range).filter(e => e.category === 'runs');
    const bands = heartRateBands(runs, averageHeartRates(input));
    expect([...bands.keys()]).toEqual([150]);
    expect(bands.get(150)).toHaveLength(2);
    expect(overallPace(bands.get(150)!, 'run', false)).toEqual('5:40 /km');
    expect(overallPace(runs, 'run', false)).toEqual('5:30 /km');
    expect(distanceFor(runs)).toBe(62000);
    expect(distanceFor(runs.filter(e => e.id === 'unmeasured'))).toBeNull();
    expect(render('running', { ...state, external_activities: [activity('time only', { distance_m: null })] })).toContain('Sessions by week');
  });

  it('uses the longest running stretch for fastest pace, even when the whole run is slower', () => {
    const input = { ...state, external_activities: [
      activity('steady'), activity('breaks', { distance_m: 6000, moving_time_sec: 2400, run_parts: JSON.stringify([
        { kind: 'run', distance_m: 3000, moving_s: 800 }, { kind: 'walk', distance_m: 3000, moving_s: 1600 },
      ]) }),
      activity('short', { distance_m: 1500, moving_time_sec: 200 }),
      activity('walked', { run_parts: JSON.stringify([{ kind: 'walk', distance_m: 5000, moving_s: 2300 }]) }),
    ] };
    const runs = buildHistory(input, today, false).filter(e => e.category === 'runs');
    expect(runs).toHaveLength(3);
    expect(bestEfforts(runs).fastest?.id).toBe('breaks');
    expect(bestEfforts(runs).longest?.id).toBe('breaks');
  });
});

const day = (date: string, recovery_score: number | null): RecoveryDay => ({
  source: 'whoop', date, recovery_score, hrv_rmssd_ms: 50, resting_hr: null, sleep_ms: null, day_strain: 0, calibrating: false,
});

describe('private recovery', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads long comparisons in bounded, account-checked chunks and keeps only the last cycle per date', async () => {
    const signal = new AbortController().signal;
    const call = vi.fn()
      .mockResolvedValueOnce(Response.json({ days: [day('2025-01-01', 22), day('2025-01-01', 67)] }))
      .mockResolvedValueOnce(Response.json({ days: [day('2026-06-01', 71)] }));
    vi.stubGlobal('fetch', call);
    const rows = await fetchRecovery('demo', '2025-01-01', '2026-06-01', signal);
    expect(call.mock.calls.map(([path]) => path)).toEqual([
      '/api/me/recovery?from=2025-01-01&to=2026-02-05', '/api/me/recovery?from=2026-02-06&to=2026-06-01',
    ]);
    for (const [, init] of call.mock.calls) expect(init).toMatchObject({ signal, headers: { 'x-tresfort-account': 'demo' } });
    expect(rows.map(r => r.recovery_score)).toEqual([71, 67]);
  });

  it('propagates account changes and rejects malformed responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ error: 'account_changed' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ days: [day('2022-01-01', 40)] })));
    const read = () => fetchRecovery('demo', range.from, today, new AbortController().signal);
    await expect(read()).rejects.toThrow(AccountChangedError);
    await expect(read()).rejects.toThrow('unreadable_recovery');
  });

  it('averages each reading independently and links only current dates to their own sessions', () => {
    const days = [day(today, null), day(range.from, 66), day(range.previous!.to, 90)];
    const current = inPeriod(days, range);
    expect(average(current, 'recovery_score')).toEqual({ count: 1, value: 66 });
    expect(average(current, 'resting_hr')).toEqual({ count: 0, value: null });
    expect(average(current, 'day_strain')).toEqual({ count: 2, value: 0 });
    const html = renderToStaticMarkup(createElement(RecoveryReport, { days, range, entries: buildHistory(state, today, false) }));
    expect(html).toContain('66%');
    expect(html).toContain('Previous 90%');
    expect(html).toContain('#activity/activity%3Aearly%2F1');
    expect(html).toContain('Garmin Test');
    expect(html).not.toContain('#activity/activity%3Aold');
  });
});
