/** A buddy sees whether a planned day happened, never a log of activities. */
import type { BuddyCalendar, BuddyDay, BuddyEventKind } from './buddies';
import { addDays, projectCalendar, weekdayOf } from './calendarProjection';
import { sharedText } from './groupSafety';
import { WEEKDAYS, type PlanMeta, type SessionRow } from './types';

/** Same fallback as push quiet hours. Keep all comparisons on the member's
 * civil calendar, including short and long days across daylight saving. */
export function buddyClock(timezone: string | null) {
  const format = (timeZone: string) => new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', hourCycle: 'h23',
  });
  let clock: Intl.DateTimeFormat;
  try { clock = format(timezone || 'America/Los_Angeles'); }
  catch { clock = format('America/Los_Angeles'); }
  return (ms: number) => {
    const parts = clock.formatToParts(ms);
    const get = (type: string) => parts.find(p => p.type === type)!.value;
    return { date: [get('year'), get('month'), get('day')].join('-'), hour: Number(get('hour')) };
  };
}

export function buddyLocalTime(timezone: string | null, now: number) {
  return buddyClock(timezone)(now);
}

export function buddyDates(date: string) {
  const monday = addDays(date, -WEEKDAYS.indexOf(weekdayOf(date)));
  const yesterday = addDays(date, -1);
  const dates: string[] = [];
  // On Mondays still check Sunday's alert without counting it in this week.
  for (let d = yesterday < monday ? yesterday : monday; d <= date; d = addDays(d, 1)) dates.push(d);
  return { dates, monday, yesterday };
}

export interface BuddyPlan {
  id: string;
  meta: PlanMeta;
  names: Map<string, string>;
}

export type BuddySession = Pick<SessionRow,
  'date' | 'slot' | 'kind' | 'workout_id' | 'status' | 'updated_at' | 'completed_at'> & { moved: number; assigned: boolean };

export interface BuddyDayEvidence {
  day: BuddyDay;
  /** For determining whether the workout followed a nudge. Never on the wire. */
  completedAt: number | null;
}

function result(status: BuddyDay['status'], name: string | null = null, completedAt: number | null = null): BuddyDayEvidence {
  return { day: { status, name }, completedAt };
}

function safeName(value?: string): string | null {
  // Use the same content filter as groups, and only a short single line in a notification.
  const name = value?.trim();
  if (!name || name.length > 100 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) return null;
  return sharedText(name, '') || null;
}

export function buddyDay(input: {
  date: string;
  today: string;
  plan: BuddyPlan | undefined;
  sessions: BuddySession[];
  event: boolean;
  activities: { shared: number; completed_at: number | null }[];
  /** On the acceptance date, an earlier completion must not become visible. */
  acceptedAt?: number;
}): BuddyDayEvidence {
  const { date, today, plan, sessions, event, activities, acceptedAt } = input;
  if (!plan) return result('silent');

  // Replay the plan as it stood on that date. Ask the shared projection for
  // intent only: an actual (including freestyle) can satisfy that intent but
  // must not turn a rest day into a missed or newly scheduled workout.
  const { schedule, trips, program } = plan.meta;
  const [cell] = projectCalendar(plan, schedule, [], date, date, date, plan.names.keys(), trips, [], [], program);
  if (!cell || cell.trip_type) return result('silent');

  const primary = sessions.find(s => !s.slot);
  // Partner starts, discarded restarts and on-demand workouts can all
  // have a workout id and a positive attempt. Only a calendar write makes
  // a dated exception. Any completion can still fulfill the normal plan.
  const pinned = sessions.find(s => s.assigned && s.kind !== 'freestyle' && s.status !== 'skipped'
    && s.workout_id && plan.names.has(s.workout_id));
  const skipped = primary?.status === 'skipped' && !primary.moved && !pinned && !cell.extras?.length && !event;
  const workout = pinned?.workout_id
    ?? (primary?.status === 'skipped' && !skipped ? null : cell.workout_id)
    ?? cell.extras?.[0];
  const completed = sessions.filter(s => s.status === 'completed');
  const visible = activities.filter(a => a.shared);
  if (!completed.length && !visible.length && activities.length) return result('silent');
  if (!workout && !event) return result('rest');

  const name = safeName(workout ? plan.names.get(workout) : undefined);
  if (completed.length || visible.length) {
    const times = [...completed, ...visible].flatMap(r => r.completed_at == null ? [] : [r.completed_at]);
    const at = times.length ? Math.min(...times) : null;
    if (acceptedAt != null && (at == null || at < acceptedAt)) return result('silent');
    return result('done', name, at);
  }
  if (skipped) {
    if (acceptedAt != null && primary.updated_at < acceptedAt) return result('silent');
    return result('skipped', name);
  }
  return result(date < today ? 'missed' : 'planned', name);
}

/** Recheck derived alerts against the current view. A late sync, move or
 * revoked sharing setting can invalidate an earlier conclusion. */
export function isCurrentBuddyUpdate(calendar: BuddyCalendar, kind: BuddyEventKind, day: string): boolean {
  const yesterday = calendar.yesterday.status;
  switch (kind) {
    case 'finished':
      return day === calendar.date ? calendar.today.status === 'done'
        : day === addDays(calendar.date, -1) && yesterday === 'done';
    case 'missed': return day === calendar.date && yesterday === 'missed';
    case 'upcoming': case 'missed_upcoming':
      return day === calendar.date && yesterday === 'missed' && calendar.today.status === 'planned';
    case 'skipped': return day === calendar.date && (yesterday === 'missed' || yesterday === 'skipped');
    default: return true;
  }
}
