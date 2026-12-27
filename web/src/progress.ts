import { formatPace, paceEffort, SHORTEST_PACE_RUN_METERS, type Entry } from './activity';
import type { StateResponse } from './api';
import type { Range } from './analysis';

export type Discipline = 'run' | 'ride';
type Period = Pick<Range, 'from' | 'to'>;

export function inPeriod<T extends { date: string }>(items: T[], range: Period): T[] {
  return items.filter(item => item.date >= range.from && item.date <= range.to);
}

/** Preserve unknown distance for a time-only session or week. */
export function distanceFor(entries: Entry[]) {
  return entries.reduce<number | null>((sum, e) => e.meters === null ? sum : (sum ?? 0) + e.meters, null);
}

/** A measured session contributes both distance and moving time or neither. */
export function overallPace(entries: Entry[], kind: Discipline, miles: boolean) {
  const measured = entries.filter(e => e.meters && e.seconds > 0);
  return formatPace({ kind, distance_m: distanceFor(measured), seconds: measured.reduce((s, e) => s + e.seconds, 0) }, miles);
}

export function averageHeartRates(state: StateResponse) {
  const rates = new Map<string, number>();
  for (const a of state.external_activities) if (a.average_hr && a.average_hr > 0) rates.set(`activity:${a.id}`, a.average_hr);
  for (const a of state.activities ?? []) if (a.avg_hr && a.avg_hr > 0) rates.set(`logged:${a.id}`, a.avg_hr);
  return rates;
}

/** Session average heart rate is a whole-workout reading, never an interval sample. */
export function heartRateBands(entries: Entry[], rates: Map<string, number>) {
  const bands = new Map<number, Entry[]>();
  for (const e of entries) {
    const rate = rates.get(e.key);
    if (!rate || !e.meters || !e.seconds) continue;
    const low = Math.floor(rate / 10) * 10;
    const group = bands.get(low) ?? [];
    group.push(e);
    bands.set(low, group);
  }
  return bands;
}

export function bestEfforts(entries: Entry[]) {
  let longest: Entry | null = null;
  let fastest: Entry | null = null;
  let speed = 0;
  for (const e of entries) {
    if (e.meters && e.meters > (longest?.meters ?? 0)) longest = e;
    const effort = paceEffort(e);
    if (effort.meters >= SHORTEST_PACE_RUN_METERS && effort.seconds > 0 && effort.meters / effort.seconds > speed) {
      speed = effort.meters / effort.seconds;
      fastest = e;
    }
  }
  return { longest, fastest };
}
