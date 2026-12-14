/** Directional buddy relationships and fixed check-ins. No plan mutation or push I/O. */
import {
  isBuddyAction, type BuddyAction, type BuddyCalendar, type BuddyCandidate, type BuddyDay,
  type BuddyEventKind, type BuddyPair, type BuddySettings, type BuddyState, type BuddyUpdate,
} from '../buddies';
import { buddyLocalTime, isCurrentBuddyUpdate } from '../buddyCalendar';
import { addDays } from '../calendarProjection';
import { sharedText } from '../groupSafety';
import { buddyCalendar } from './buddyCalendar';

// Arguments are SQL column references or bound placeholders, never user input.
const allowed = (a: string, b: string) => `
  NOT EXISTS (SELECT 1 FROM group_member_blocks b WHERE b.active=1 AND
    ((b.blocker_id=${a} AND b.blocked_id=${b}) OR (b.blocker_id=${b} AND b.blocked_id=${a})))
  AND NOT EXISTS (SELECT 1 FROM group_sharing_restrictions r WHERE r.active=1 AND r.user_id IN (${a},${b}))
  AND NOT EXISTS (SELECT 1 FROM account_deletion_intents d WHERE d.user_id IN (${a},${b}))
  AND NOT EXISTS (SELECT 1 FROM account_deletion_receipts d WHERE d.user_id IN (${a},${b}))`;

const sharesGroup = (a: string, b: string) => `EXISTS (
  SELECT 1 FROM group_members a JOIN group_members other ON other.group_id=a.group_id
  WHERE a.user_id=${a} AND other.user_id=${b})`;

// Also used at the point of scheduling and delivery. A pending request
// grants no access to a calendar. Accepted pairs survive group departure.
export const BUDDY_ALLOWED = `${allowed('p.member_id', 'p.buddy_id')}
  AND (p.status <> 'pending' OR ${sharesGroup('p.member_id', 'p.buddy_id')})`;

// Ignore stale invitations, superseded messages and withdrawn alert types.
// A buddy who encouraged the member that day can see the follow-up.
export const BUDDY_EVENT_ALLOWED = `e.withdrawn=0 AND (
  (p.status='pending' AND e.kind='request' AND e.recipient_id=p.buddy_id)
  OR (p.status='declined' AND e.kind='declined' AND e.recipient_id=p.member_id)
  OR (p.status='ended' AND e.kind='ended' AND e.recipient_id IN (p.member_id,p.buddy_id))
  OR (p.status='active' AND (
    (e.recipient_id=p.member_id AND e.kind IN ('accepted','nudge'))
    OR (e.recipient_id=p.buddy_id AND (
      e.kind IN ('ask','reply')
      OR (e.kind IN ('missed','skipped') AND p.missed=1)
      OR (e.kind='upcoming' AND p.upcoming=1)
      OR (e.kind='missed_upcoming' AND p.missed=1 AND p.upcoming=1)
      OR (e.kind='finished' AND (p.finished=1 OR e.encouraged=1))
    ))
  ))
)`;

const live = "status IN ('active','pending')";
const fresh = 'NOT EXISTS (SELECT 1 FROM buddy_actions WHERE id=?1)';
const oneDay = 86_400_000;

// Count across earlier pair ids too. Ending and recreating a relationship
// must not reset a member's civil-day limit.
// For display, only the sender needs that full count. The recipient sees
// just messages still available in this relationship.
const countToday = (kind: 'ask' | 'nudge', day: string, viewer?: string) => `(
  SELECT COUNT(*) FROM buddy_pairs past JOIN buddy_nudges n ON n.pair_id=past.id
  WHERE past.member_id=p.member_id AND past.buddy_id=p.buddy_id AND n.day=${day} AND n.kind='${kind}'
    ${viewer ? `AND (n.sender_id=${viewer} OR (n.pair_id=p.id AND EXISTS (
      SELECT 1 FROM buddy_events e WHERE e.id=n.id AND e.recipient_id=${viewer} AND e.withdrawn=0)))` : ''})`;

type Result = { ok: true } | { error: string; status: 400 | 403 | 404 | 409 | 429 };
const conflict: Result = { error: 'conflict', status: 409 };
const unavailable: Result = { error: 'unavailable', status: 404 };
const limited: Result = { error: 'daily_limit', status: 429 };

function preferences(s: BuddySettings) {
  return [Number(s.missed), Number(s.upcoming), Number(s.finished), Number(s.names), s.hour];
}

async function fingerprint(action: BuddyAction) {
  const payload = [action.action, 'pair_id' in action ? action.pair_id : action.buddy_id,
    'settings' in action && preferences(action.settings), 'expected' in action && preferences(action.expected),
    'day' in action && action.day,
    'nudge_id' in action && action.nudge_id, 'message' in action && action.message];
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export async function writeBuddy(
  db: D1Database, userId: string, action: BuddyAction, now = Date.now(), pushEnabled = false,
): Promise<Result> {
  if (!isBuddyAction(action)) return { error: 'invalid_action', status: 400 };
  const pairId = action.action === 'request' ? action.id : action.pair_id;
  const hash = await fingerprint(action);
  async function receipt(): Promise<Result | null> {
    const row = await db.prepare('SELECT actor_id, intent_sha256 FROM buddy_actions WHERE id=?1')
      .bind(action.id).first<{ actor_id: string; intent_sha256: string }>();
    if (!row) return null;
    return row.actor_id === userId && row.intent_sha256 === hash ? { ok: true } : conflict;
  }
  const retry = await receipt();
  if (retry) return retry;

  // Each first statement rechecks access and claims the intent under D1's
  // write lock. The receipt and optional feed event commit with it or not at all.
  async function save(statement: D1PreparedStatement, failure: Result,
    event?: { recipient: string; kind: BuddyEventKind; day: string }): Promise<Result> {
    const batch = [
      statement,
      db.prepare(`INSERT INTO buddy_actions(id,pair_id,actor_id,intent_sha256)
        SELECT ?1,?2,?3,?4 WHERE changes()>0`).bind(action.id, pairId, userId, hash),
    ];
    if (event) batch.push(db.prepare(`INSERT INTO buddy_events(id,pair_id,recipient_id,kind,day,created_at,push_enabled)
      SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE changes()>0`)
      .bind(action.id, pairId, event.recipient, event.kind, event.day, now, Number(pushEnabled)));
    const [result] = await db.batch(batch);
    if (result?.meta.changes) return { ok: true };
    return await receipt() ?? failure;
  }

  if (action.action === 'request') {
    const eligible = `?2<>?3 AND ${allowed('?2', '?3')} AND ${sharesGroup('?2', '?3')}`;
    const count = `(SELECT COUNT(*) FROM buddy_pairs WHERE member_id=?2 AND ${live})`;
    const recent = `EXISTS (SELECT 1 FROM buddy_pairs WHERE member_id=?2 AND buddy_id=?3 AND created_at>?4)`;
    const target = await db.prepare(`SELECT timezone, ${count} AS total, ${recent} AS recent
      FROM users WHERE id=?2 AND ${eligible}`).bind(action.id, userId, action.buddy_id, now - oneDay)
      .first<{ timezone: string | null; total: number; recent: number }>();
    if (!target) return unavailable;
    if (target.recent || target.total >= 3) {
      return await receipt() ?? (target.recent ? limited : { error: 'buddy_limit', status: 409 });
    }
    return save(db.prepare(`INSERT INTO buddy_pairs
      (id,member_id,buddy_id,status,missed,upcoming,finished,names,hour,created_at,updated_at,finished_since)
      SELECT ?1,?2,?3,'pending',?5,?6,?7,?8,?9,?10,?10,CASE WHEN ?7=1 THEN ?10 END
      WHERE ${eligible} AND ${fresh} AND ${count}<3 AND NOT ${recent}
      ON CONFLICT DO NOTHING`)
      .bind(action.id, userId, action.buddy_id, now - oneDay, ...preferences(action.settings), now),
      conflict, { kind: 'request', recipient: action.buddy_id, day: buddyLocalTime(target.timezone, now).date });
  }

  const pair = await db.prepare(`SELECT p.member_id,p.buddy_id,p.status,p.accepted_at,u.timezone
    FROM buddy_pairs p JOIN users u ON u.id=p.member_id
    WHERE p.id=?1 AND ?2 IN (p.member_id,p.buddy_id) AND ${BUDDY_ALLOWED}`)
    .bind(pairId, userId).first<{
      member_id: string; buddy_id: string; status: string; accepted_at: number; timezone: string | null;
    }>();
  if (!pair) return unavailable;
  const member = userId === pair.member_id;
  const recipient = member ? pair.buddy_id : pair.member_id;
  const day = buddyLocalTime(pair.timezone, now).date;
  const permitted = `p.id=?2 AND p.${member ? 'member_id' : 'buddy_id'}=?3 AND ${BUDDY_ALLOWED} AND ${fresh}`;
  if (action.action === 'settings') {
    if (!member) return unavailable;
    // Editing the time in a stale tab must not restore, for example, a
    // workout name that has since been hidden on another device.
    return save(db.prepare(`UPDATE buddy_pairs AS p SET missed=?4,upcoming=?5,finished=?6,names=?7,hour=?8,updated_at=?9,
      finished_since=CASE WHEN ?6=1 THEN COALESCE(p.finished_since,?9) END
      WHERE ${permitted} AND p.${live}
        AND (p.missed,p.upcoming,p.finished,p.names,p.hour)=(?10,?11,?12,?13,?14)`)
      .bind(action.id, pairId, userId, ...preferences(action.settings), now, ...preferences(action.expected)), conflict);
  }
  if (!('day' in action)) {
    const kind = action.action;
    if ((kind === 'cancel' && !member) || ((kind === 'accept' || kind === 'decline') && member)) return unavailable;
    const status = { accept: 'active', decline: 'declined', cancel: 'cancelled', end: 'ended' }[kind];
    const event = { accept: 'accepted', decline: 'declined', cancel: null, end: 'ended' } as const;
    return save(db.prepare(`UPDATE buddy_pairs AS p SET status=?4,updated_at=?5,
      accepted_at=CASE WHEN ?4='active' THEN ?5 ELSE accepted_at END
      WHERE ${permitted} AND p.status=?6`)
      .bind(action.id, pairId, userId, status, now, kind === 'end' ? 'active' : 'pending'),
      conflict, event[kind] ? { recipient, kind: event[kind], day } : undefined);
  }

  const kind = action.action;
  const maySend = kind === 'nudge' ? !member : member;
  if (pair.status !== 'active' || !maySend) return unavailable;
  if (action.day !== day && !(kind === 'reply' && action.day === addDays(day, -1))) {
    return { error: 'stale_day', status: 409 };
  }
  if (kind === 'ask') {
    const calendar = await buddyCalendar(db, pair.member_id, now, pair.accepted_at);
    if (calendar.today.status !== 'planned') return { error: 'not_planned', status: 409 };
  }
  const guard = kind === 'reply' ? `EXISTS (
    SELECT 1 FROM buddy_nudges n JOIN buddy_events sent ON sent.id=n.id AND sent.withdrawn=0
    WHERE n.id=?7 AND n.pair_id=p.id AND n.day=?5 AND n.kind='nudge' AND n.sender_id=p.buddy_id)`
    : `${countToday(kind, '?5')} < ${kind === 'nudge' ? 3 : 1}`;
  return save(db.prepare(`INSERT INTO buddy_nudges(id,pair_id,sender_id,kind,day,message,reply_to,created_at)
    SELECT ?1,p.id,?3,?4,?5,?6,?7,?8 FROM buddy_pairs p
    WHERE ${permitted} AND p.status='active' AND ${guard}
      AND EXISTS (SELECT 1 FROM users WHERE id=p.member_id AND timezone IS ?9)
    ON CONFLICT DO NOTHING`).bind(action.id, pairId, userId, kind, action.day,
    'message' in action ? action.message : null, 'nudge_id' in action ? action.nudge_id : null, now, pair.timezone),
    kind === 'reply' ? conflict : limited, { kind, recipient, day: action.day });
}

interface PairRow {
  id: string;
  status: BuddyPair['status'];
  member_id: string;
  name: string | null;
  missed: number;
  upcoming: number;
  finished: number;
  names: number;
  hour: number;
  asked_today: number;
  nudges_today: number;
  yesterday_alert: 'missed' | 'missed_upcoming' | 'skipped' | null;
}

interface CandidateRow { id: string; name: string | null; group_name: string | null }
const displayName = (name: string | null) => sharedText(name?.trim() || null, 'Member') || 'Member';

// Pick the same first shared group on both sides. A former group is never
// consulted, and its nickname cannot leak into a different relationship.
const peer = `JOIN users u ON u.id=CASE WHEN p.member_id=?1 THEN p.buddy_id ELSE p.member_id END`;
const peerName = `(
  SELECT COALESCE(theirs.display_name,u.display_name) FROM group_members mine JOIN group_members theirs ON theirs.group_id=mine.group_id
  JOIN groups g ON g.id=mine.group_id WHERE mine.user_id=?1 AND theirs.user_id=u.id
  ORDER BY g.created_at,g.id LIMIT 1)`;

function candidates(rows: CandidateRow[]) {
  const people = new Map<string, BuddyCandidate>();
  for (const row of rows) {
    const candidate: BuddyCandidate = people.get(row.id) ?? { id: row.id, name: displayName(row.name), groups: [] };
    const group = sharedText(row.group_name, 'Private group') || 'Private group';
    if (!candidate.groups.includes(group)) candidate.groups.push(group);
    people.set(row.id, candidate);
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function publicCalendar(calendar: BuddyCalendar, row: PairRow, member: boolean): BuddyPair['calendar'] {
  function visible(day: BuddyDay, yesterday: boolean): BuddyDay {
    if (member) return { status: day.status, name: day.name };
    const rest: BuddyDay = { status: 'rest', name: null };
    const name = row.names ? day.name : null;
    if (yesterday) {
      // Only a still-applicable alert can reveal yesterday's workout. A
      // “Not today” reply changes the alert to skipped, never the actual plan.
      if (!row.yesterday_alert || !isCurrentBuddyUpdate(calendar, row.yesterday_alert, calendar.date)) return rest;
      return { status: row.yesterday_alert === 'skipped' ? 'skipped' : day.status, name };
    }
    return day.status === 'done' || day.status === 'planned' ? { status: day.status, name } : rest;
  }
  return {
    date: calendar.date, planned: calendar.planned, done: calendar.done,
    today: visible(calendar.today, false), yesterday: visible(calendar.yesterday, true),
  };
}

export async function readBuddies(db: D1Database, userId: string, now = Date.now()): Promise<BuddyState> {
  const active = await db.prepare(`SELECT p.id,p.member_id,p.accepted_at FROM buddy_pairs p
    WHERE (p.member_id=?1 OR p.buddy_id=?1) AND p.status='active' AND ${BUDDY_ALLOWED}`)
    .bind(userId).all<{ id: string; member_id: string; accepted_at: number }>();
  const calendars = new Map<string, BuddyCalendar>();
  await Promise.all(active.results.map(async p => {
    calendars.set(p.id, await buddyCalendar(db, p.member_id, now, p.accepted_at));
  }));
  const days = JSON.stringify(Object.fromEntries([...calendars].map(([id, c]) => [id, c.date])));

  // A block, account closure, end or settings change while computing the
  // calendars must take effect before projecting the response. No workout
  // evidence is returned for a request or an unrelated user.
  const [people, pairs, updates] = await db.batch<unknown>([
    db.prepare(`SELECT u.id, COALESCE(theirs.display_name,u.display_name) AS name,
      CASE WHEN g.created_by=?1 OR (EXISTS (
        SELECT 1 FROM group_members creator WHERE creator.group_id=g.id AND creator.user_id=g.created_by)
        AND ${allowed('?1', 'g.created_by')}) THEN g.name END AS group_name
      FROM group_members mine JOIN group_members theirs ON theirs.group_id=mine.group_id
      JOIN users u ON u.id=theirs.user_id JOIN groups g ON g.id=mine.group_id
      WHERE mine.user_id=?1 AND u.id<>?1 AND ${allowed('?1', 'u.id')}
        AND NOT EXISTS (SELECT 1 FROM buddy_pairs p WHERE p.member_id=?1 AND p.buddy_id=u.id AND p.${live})
      ORDER BY g.created_at,g.id,u.id`).bind(userId),
    db.prepare(`SELECT p.id,p.member_id,p.status,p.missed,p.upcoming,p.finished,p.names,p.hour,
        ${peerName} AS name,
        ${countToday('ask', 'days.value', '?1')} AS asked_today,
        ${countToday('nudge', 'days.value', '?1')} AS nudges_today,
        (SELECT e.kind FROM buddy_events e WHERE e.pair_id=p.id AND e.day=days.value
          AND e.kind IN ('missed','skipped','missed_upcoming') AND ${BUDDY_EVENT_ALLOWED}) AS yesterday_alert
      FROM buddy_pairs p ${peer} LEFT JOIN json_each(?2) days ON days.key=p.id
      WHERE (p.member_id=?1 OR p.buddy_id=?1) AND p.${live} AND ${BUDDY_ALLOWED}
      ORDER BY p.created_at,p.id`).bind(userId, days),
    db.prepare(`SELECT e.id,e.pair_id,e.day,e.kind,e.created_at,${peerName} AS name,
        n.message, reply.message AS reply
      FROM buddy_events e JOIN buddy_pairs p ON p.id=e.pair_id ${peer}
      LEFT JOIN buddy_nudges n ON n.id=e.id AND n.pair_id=e.pair_id
      LEFT JOIN buddy_nudges reply ON reply.reply_to=n.id AND reply.pair_id=p.id
      WHERE e.recipient_id=?1 AND ${BUDDY_ALLOWED} AND ${BUDDY_EVENT_ALLOWED}
      ORDER BY e.created_at DESC,e.rowid DESC LIMIT 50`).bind(userId),
  ]);
  const visible: BuddyPair[] = [];
  for (const row of pairs!.results as PairRow[]) {
    const member = row.member_id === userId;
    const calendar = row.status === 'active' ? calendars.get(row.id) : undefined;
    if (!calendar && row.status === 'active') continue; // accepted after the initial read
    visible.push({
      id: row.id, role: member ? 'member' : 'buddy', status: row.status, name: displayName(row.name),
      settings: { missed: !!row.missed, upcoming: !!row.upcoming, finished: !!row.finished, names: !!row.names, hour: row.hour },
      asked_today: !!row.asked_today, nudges_today: row.nudges_today,
      calendar: calendar ? publicCalendar(calendar, row, member) : null,
    });
  }
  return {
    candidates: candidates(people!.results as CandidateRow[]),
    pairs: visible,
    updates: (updates!.results as BuddyUpdate[]).filter(e => {
      const calendar = calendars.get(e.pair_id);
      return calendar ? isCurrentBuddyUpdate(calendar, e.kind, e.day)
        : e.kind === 'request' || e.kind === 'declined' || e.kind === 'ended';
    }).map(e => ({ ...e, name: displayName(e.name) })),
  };
}
