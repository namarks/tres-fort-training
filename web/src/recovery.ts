import { addDays } from '../../src/calendarProjection';
import { request } from './api';

/** The private subset of GET /api/me/recovery used on Progress. */
export interface RecoveryDay {
  date: string;
  source: 'whoop';
  recovery_score: number | null;
  sleep_ms: number | null;
  hrv_rmssd_ms: number | null;
  resting_hr: number | null;
  day_strain: number | null;
  calibrating: boolean | null;
}

export const READINGS = {
  recovery_score: 'Recovery', sleep_ms: 'Sleep', hrv_rmssd_ms: 'HRV',
  resting_hr: 'Resting HR', day_strain: 'Strain',
};
export type Reading = keyof typeof READINGS;
export const readingKeys = Object.keys(READINGS) as Reading[];

/** The API sorts by wake time within each date. Keep the last cycle as a
 * unit, so we never assemble a day out of two distinct sleep records. */
export async function fetchRecovery(accountId: string, from: string, to: string, signal: AbortSignal) {
  const dates = new Map<string, RecoveryDay>();
  // The endpoint accepts at most 400 days between dates, including for All time.
  for (let start = from; start <= to;) {
    const limit = addDays(start, 400);
    const end = limit < to ? limit : to;
    const data = await request<{ days: RecoveryDay[] }>('GET',
      `/api/me/recovery?from=${start}&to=${end}`, undefined, accountId, signal);
    if (!Array.isArray(data?.days)) throw new Error('unreadable_recovery');
    for (const row of data.days) {
      if (row?.source !== 'whoop' || typeof row.date !== 'string' || row.date < start || row.date > end
        || readingKeys.some(key => row[key] != null && !Number.isFinite(row[key]))) throw new Error('unreadable_recovery');
      dates.set(row.date, row);
    }
    if (end === to) break;
    start = addDays(end, 1);
  }
  return [...dates.values()].filter(row => readingKeys.some(key => row[key] != null)).reverse();
}

export function average(days: RecoveryDay[], key: Reading) {
  const values = days.map(d => d[key]).filter((n): n is number => n != null);
  return { count: values.length, value: values.length ? values.reduce((n, v) => n + v, 0) / values.length : null };
}
