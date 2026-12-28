/** A morning check-in and at most one finish per pair and member day.
 * The private feed works even when external delivery is disabled. */
import type { BuddyCalendar, BuddyEventKind } from '../buddies';
import { buddyLocalTime, isCurrentBuddyUpdate } from '../buddyCalendar';
import { addDays } from '../calendarProjection';
import { logUnexpectedError } from '../errors';
import { BUDDY_ALLOWED, BUDDY_ASK_UNANSWERED, BUDDY_EVENT_ALLOWED } from './buddies';
import { buddyCalendar, buddyCalendarEvidence } from './buddyCalendar';
import { inQuietHours, sendPushNotification, type PushDeps } from './pushNotifications';

const dayMs = 86_400_000;
const hourMs = 3_600_000;
/** How many later hourly checks may still send a morning alert. A cron tick
 * can fail or be skipped, and one local hour a year doesn't exist. */
const morningRetries = 2;
interface Pair {
  id: string;
  member_id: string;
  timezone: string | null;
  accepted_at: number;
  updated_at: number;
  hour: number;
  missed: number;
  upcoming: number;
  finished_since: number | null;
  encouraged: number;
}

/** Due at the chosen hour, or shortly after it when that check never ran.
 * The event ID allows one alert a day. A later check covers only settings
 * already in force at the chosen hour, so turning alerts on afterwards
 * never reports a miss from before. Nothing is made up past midnight: the
 * alert is about the day before, and expires with the member's day. */
export function morningDue(pair: Pick<Pair, 'hour' | 'updated_at'>, hour: number, now: number): boolean {
  const late = hour - pair.hour;
  return late === 0 || (late > 0 && late <= morningRetries && pair.updated_at <= now - late * hourMs);
}

export function morningUpdate(
  calendar: BuddyCalendar, pair: Pick<Pair, 'missed' | 'upcoming'>, notToday: boolean,
): BuddyEventKind | null {
  const status = calendar.yesterday.status;
  if (status === 'skipped' || (status === 'missed' && notToday)) return pair.missed ? 'skipped' : null;
  if (status !== 'missed') return null;
  if (pair.upcoming && calendar.today.status === 'planned') return pair.missed ? 'missed_upcoming' : 'upcoming';
  return pair.missed ? 'missed' : null;
}

async function checkPair(db: D1Database, p: Pair, now: number, pushEnabled: boolean) {
  const { date, hour } = buddyLocalTime(p.timezone, now);
  const morning = morningDue(p, hour, now) && (p.missed || p.upcoming);
  if (!morning && p.finished_since === null && !p.encouraged) return;
  const yesterday = addDays(date, -1);
  const { calendar, completedAt, yesterdayCompletedAt } = await buddyCalendarEvidence(db, p.member_id, now, p.accepted_at);
  if (calendar.date !== date || calendar.hour !== hour) return; // zone changed during projection
  const notes = await db.prepare(`SELECT n.day,n.kind,n.message,n.created_at FROM buddy_nudges n
    JOIN buddy_events e ON e.id=n.id AND e.withdrawn=0
    WHERE n.pair_id=?1 AND n.day IN (?2,?3) AND n.kind IN ('nudge','reply')`)
    .bind(p.id, date, yesterday).all<{ day: string; kind: string; message: string; created_at: number }>();
  const writes: D1PreparedStatement[] = [];
  function enqueue(kind: BuddyEventKind, day: string, encouraged = false) {
    // A change to sharing or a block while reading the calendar wins.
    const id = `${kind === 'finished' ? 'finished' : 'morning'}:${p.id}:${day}`;
    writes.push(db.prepare(`INSERT INTO buddy_events (id,pair_id,recipient_id,kind,day,created_at,push_enabled,encouraged)
      SELECT ?1,p.id,p.buddy_id,?2,?3,?4,?5,?9 FROM buddy_pairs p
      JOIN users u ON u.id=p.member_id
      WHERE p.id=?6 AND p.status='active' AND p.updated_at=?7 AND u.timezone IS ?8 AND ${BUDDY_ALLOWED}
        AND (?2 IN ('skipped','finished') OR NOT EXISTS (
          SELECT 1 FROM buddy_nudges n JOIN buddy_events sent ON sent.id=n.id AND sent.withdrawn=0
          WHERE n.pair_id=p.id AND n.day=date(?3,'-1 day') AND n.message='Not today'))
      ON CONFLICT(id) DO NOTHING`).bind(id, kind, day, now, Number(pushEnabled), p.id, p.updated_at, p.timezone, Number(encouraged)));
  }
  if (morning) {
    const skipped = notes.results.some(n => n.day === yesterday && n.message === 'Not today');
    const kind = morningUpdate(calendar, p, skipped);
    if (kind) enqueue(kind, date);
  }
  // Also check yesterday so the last hour of the day isn't lost at midnight.
  for (const [day, at] of [[date, completedAt], [yesterday, yesterdayCompletedAt]] as const) {
    if (at == null || at < p.accepted_at || at > now || at <= now - dayMs) continue;
    const encouraged = notes.results.some(n => n.day === day && n.kind === 'nudge' && n.created_at < at);
    // Unrelated sharing edits do not interrupt continuous opt-in. The
    // separate acceptance check above applies to preferences set on invite.
    if ((p.finished_since !== null && at >= p.finished_since) || encouraged) enqueue('finished', day, encouraged);
  }
  if (writes.length) await db.batch(writes);
}

export async function runBuddyCron(db: D1Database, deps: PushDeps) {
  const now = deps.now ?? Date.now();
  const pairs = await db.prepare(`SELECT p.id,p.member_id,p.accepted_at,p.updated_at,p.hour,
    p.missed,p.upcoming,p.finished_since,u.timezone,
    EXISTS (SELECT 1 FROM buddy_nudges n WHERE n.pair_id=p.id AND n.kind='nudge' AND n.created_at>=?1) AS encouraged
    FROM buddy_pairs p JOIN users u ON u.id=p.member_id WHERE p.status='active' AND ${BUDDY_ALLOWED}`)
    .bind(now - 2 * dayMs).all<Pair>();
  let failed = false;
  for (const p of pairs.results) {
    try { await checkPair(db, p, now, !!deps.config); }
    catch (error) {
      failed = true;
      logUnexpectedError('scheduled', error);
    }
  }
  await deliverBuddyUpdates(db, deps);
  return { failed };
}

// Don't project names, training details or messages onto a lock screen.
function notice(kind: BuddyEventKind) {
  if (kind === 'request') return 'You have a buddy request.';
  if (kind === 'ask') return 'A buddy asked for encouragement.';
  if (kind === 'nudge') return 'A buddy sent you encouragement.';
  if (kind === 'reply') return 'A buddy replied to you.';
  return 'You have a new buddy update.';
}

// Match only against the recipient's current /api/buddies response. Never
// pass an automatic event ID (which embeds a pair and day) through APNs.
async function buddyNotice(id: string, kind: BuddyEventKind) {
  const input = new TextEncoder().encode('tresfort.buddy.v1:' + id);
  const digest = await crypto.subtle.digest('SHA-256', input);
  const reference = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  const category = kind === 'nudge' ? 'BUDDY_REPLY'
    : ['ask', 'missed', 'upcoming', 'missed_upcoming'].includes(kind) ? 'BUDDY_ENCOURAGE'
    : 'BUDDY_OPEN';
  return {
    alert: { title: 'Très Fort · Buddies', body: notice(kind) },
    category, data: { buddy_event: reference },
  };
}

// A person may have already answered in the app while a device was quiet.
// Only suppress the push. Both messages still belong in the history. Match
// the same event order as the feed when two writes have the same timestamp.
const unanswered = `
  (e.kind<>'nudge' OR NOT EXISTS (SELECT 1 FROM buddy_nudges reply WHERE reply.reply_to=e.id))
  AND (e.kind<>'ask' OR ${BUDDY_ASK_UNANSWERED})`;

export async function deliverBuddyUpdates(db: D1Database, deps: PushDeps, eventId?: string) {
  if (!deps.config) return;
  const now = deps.now ?? Date.now();
  // Only events created with delivery enabled can leave the app. Quiet
  // recipients don't consume the delivery budget for other time zones.
  const pending = await db.prepare(`SELECT e.id,u.timezone,p.member_id,p.accepted_at,e.day,e.kind
    FROM buddy_events e JOIN users u ON u.id=e.recipient_id JOIN buddy_pairs p ON p.id=e.pair_id
    WHERE e.push_enabled=1 AND e.delivered_at IS NULL AND e.withdrawn=0 AND e.created_at BETWEEN ?1 AND ?2
      AND (?3 IS NULL OR e.id=?3) AND ${BUDDY_ALLOWED} AND ${BUDDY_EVENT_ALLOWED} AND ${unanswered}
    ORDER BY e.created_at,e.id`)
    .bind(now - dayMs, now, eventId ?? null).all<{
      id: string; timezone: string | null; member_id: string;
      accepted_at: number; day: string; kind: BuddyEventKind;
    }>();
  let remaining = 50;
  for (const event of pending.results) {
    if (inQuietHours(event.timezone, now)) continue;
    // An explicit ask still needs a planned workout on the same member day.
    // Automatic alerts (namespaced IDs) can be withdrawn from the feed too.
    if (event.kind === 'ask' || event.id.includes(':')) {
      const current = await buddyCalendar(db, event.member_id, now, event.accepted_at);
      if (event.kind === 'ask' && (current.date !== event.day || current.today.status !== 'planned')) {
        await db.prepare('UPDATE buddy_events SET push_enabled=0 WHERE id=?1').bind(event.id).run();
        continue;
      }
      if (!isCurrentBuddyUpdate(current, event.kind, event.day)) {
        await db.prepare('UPDATE buddy_events SET withdrawn=1 WHERE id=?1').bind(event.id).run();
        continue;
      }
    }
    const row = await db.prepare(`SELECT e.recipient_id,e.kind FROM buddy_events e JOIN buddy_pairs p ON p.id=e.pair_id
      WHERE e.id=?1 AND e.push_enabled=1 AND e.delivered_at IS NULL
        AND ${BUDDY_ALLOWED} AND ${BUDDY_EVENT_ALLOWED} AND ${unanswered}`)
      .bind(event.id).first<{ recipient_id: string; kind: BuddyEventKind }>();
    if (!row) continue;
    const { status } = await sendPushNotification(db, deps, {
      recipientId: row.recipient_id, dedupeKey: 'buddy:' + event.id, kind: 'buddy_' + row.kind,
      message: await buddyNotice(event.id, row.kind),
    });
    if (status === 'sent' || status === 'no_device' || status === 'uncertain') {
      await db.prepare('UPDATE buddy_events SET delivered_at=?2 WHERE id=?1').bind(event.id, now).run();
    }
    if (--remaining === 0) break;
  }
}
