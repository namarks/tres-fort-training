/** Directional buddy relationships and fixed check-ins. No plan mutation or push I/O. */
import {
  isBuddyAction, isBuddyInviteCode, type BuddyAction, type BuddyCalendar, type BuddyCandidate, type BuddyDay, type BuddyInvite,
  type BuddyEventKind, type BuddyPair, type BuddySettings, type BuddyState, type BuddyUpdate,
} from '../buddies';
import { buddyLocalTime, isCurrentBuddyUpdate } from '../buddyCalendar';
import { addDays } from '../calendarProjection';
import { sharedText } from '../groupSafety';
import { buddyCalendar } from './buddyCalendar';

// Arguments are SQL column references or bound placeholders, never user input.
const sharingAllowed = (...people: string[]) => `
  NOT EXISTS (SELECT 1 FROM group_sharing_restrictions r WHERE r.active=1 AND r.user_id IN (${people.join(',')}))
  AND NOT EXISTS (SELECT 1 FROM account_deletion_intents d WHERE d.user_id IN (${people.join(',')}))
  AND NOT EXISTS (SELECT 1 FROM account_deletion_receipts d WHERE d.user_id IN (${people.join(',')}))`;

const allowed = (a: string, b: string) => `
  NOT EXISTS (SELECT 1 FROM group_member_blocks b WHERE b.active=1 AND
    ((b.blocker_id=${a} AND b.blocked_id=${b}) OR (b.blocker_id=${b} AND b.blocked_id=${a})))
  AND ${sharingAllowed(a, b)}`;

const sharesGroup = (a: string, b: string) => `EXISTS (
  SELECT 1 FROM group_members a JOIN group_members other ON other.group_id=a.group_id
  WHERE a.user_id=${a} AND other.user_id=${b})`;

// Also used at the point of scheduling and delivery. A pending request
// grants no access to a calendar. Accepted pairs survive group departure.
export const BUDDY_ALLOWED = `${allowed('p.member_id', 'p.buddy_id')}
  AND (p.connection_id IS NOT NULL OR p.status <> 'pending' OR ${sharesGroup('p.member_id', 'p.buddy_id')})`;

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
// Invitations exist before a pair, so their IDs cannot live in buddy_actions.
// Reserve a single intent namespace across both tables, even on concurrent writes.
const receipts = `SELECT actor_id, intent_sha256 AS intent FROM buddy_actions WHERE id=?1
  UNION ALL SELECT owner_id, CASE WHEN id=?1 THEN 'invite' ELSE 'revoke_invite:'||id END
    FROM buddy_invites WHERE id=?1 OR revoke_id=?1`;
const fresh = `NOT EXISTS (${receipts})`;
const oneDay = 86_400_000;
// A friend may have to install the app before they can answer.
const inviteLife = 7 * oneDay;

// Mutual requests reserve one slot on each side. Once confirmed, the two
// directions each count only for their own member. Legacy support is unchanged.
const slots = (id: string) => `(SELECT COUNT(*) FROM buddy_pairs reserved
  WHERE (reserved.member_id=${id} AND reserved.${live})
    OR (reserved.buddy_id=${id} AND reserved.status='pending' AND reserved.connection_id IS NOT NULL))`;

const inviteMatch = (holder: string, code: string, now: string) =>
  `i.code=${code} AND i.owner_id<>${holder} AND i.expires_at>${now} AND ${allowed(holder, 'i.owner_id')}`;

/** The holder can check who they are about to ask. No membership, account
 * identifier, calendar, or workout data is returned by a preview. */
export async function previewBuddyInvite(db: D1Database, userId: string, code: string, now = Date.now()):
  Promise<{ name: string } | null> {
  if (!isBuddyInviteCode(code)) return null;
  const row = await db.prepare(`SELECT u.display_name FROM buddy_invites i JOIN users u ON u.id=i.owner_id
    WHERE ${inviteMatch('?1', '?2', '?3')} AND EXISTS (SELECT 1 FROM users WHERE id=?1)`)
    .bind(userId, code, now).first<{ display_name: string | null }>();
  return row ? { name: displayName(row.display_name) } : null;
}

// Use the same ordering as the feed, including for two writes in the same
// millisecond. A nudge sent before a request doesn't answer it.
export const BUDDY_ASK_UNANSWERED = `NOT EXISTS (
  SELECT 1 FROM buddy_events answer WHERE answer.pair_id=e.pair_id AND answer.day=e.day AND answer.kind='nudge'
    AND (answer.created_at>e.created_at OR (answer.created_at=e.created_at AND answer.rowid>e.rowid)))`;

// Count across earlier pair ids too. Ending and recreating a relationship
// must not reset a member's civil-day limit.
// For display, only the sender needs that full count. The recipient sees
// just messages still available in this relationship.
const countToday = (kind: 'ask' | 'nudge', day: string, viewer?: string) => `(
  SELECT COUNT(*) FROM buddy_pairs past JOIN buddy_nudges n ON n.pair_id=past.id
  WHERE past.member_id=p.member_id AND past.buddy_id=p.buddy_id AND n.day=${day} AND n.kind='${kind}'
    ${viewer ? `AND (n.sender_id=${viewer} OR (n.pair_id=p.id AND EXISTS (
      SELECT 1 FROM buddy_events e WHERE e.id=n.id AND e.recipient_id=${viewer} AND e.withdrawn=0
        ${kind === 'ask' ? `AND ${BUDDY_ASK_UNANSWERED}` : ''})))` : ''})`;

type Result = { ok: true } | { error: string; status: 400 | 403 | 404 | 409 | 429 };
const conflict: Result = { error: 'conflict', status: 409 };
const unavailable: Result = { error: 'unavailable', status: 404 };
const limited: Result = { error: 'daily_limit', status: 429 };
const full: Result = { error: 'buddy_limit', status: 409 };

function preferences(s: BuddySettings) {
  return [Number(s.missed), Number(s.upcoming), Number(s.finished), Number(s.names), s.hour];
}

async function fingerprint(action: BuddyAction) {
  if (action.action === 'invite') return 'invite';
  if (action.action === 'revoke_invite') return 'revoke_invite:' + action.invite_id;
  // Keep the fingerprints of existing requests stable. Hash the code for a
  // connect receipt so the bearer itself can be erased on consumption.
  const payload = [action.action, 'pair_id' in action ? action.pair_id : 'code' in action ? action.code : action.buddy_id,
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
  const hash = await fingerprint(action);
  async function receipt(): Promise<Result | null> {
    const row = await db.prepare(receipts).bind(action.id).first<{ actor_id: string; intent: string }>();
    if (!row) return null;
    return row.actor_id === userId && row.intent === hash ? { ok: true } : conflict;
  }
  const retry = await receipt();
  if (retry) return retry;

  if (action.action === 'invite') {
    const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0'))
      .join('').toUpperCase();
    const result = await db.prepare(`INSERT INTO buddy_invites(id,owner_id,code,created_at,expires_at)
      SELECT ?1,?2,?3,?4,?5 FROM users WHERE id=?2 AND ${sharingAllowed('?2')} AND ${fresh} AND ${slots('?2')}<3`)
      .bind(action.id, userId, code, now, now + inviteLife).run();
    if (result.meta.changes) return { ok: true };
    const used = await db.prepare(`SELECT ${slots('?1')} AS used FROM users WHERE id=?1 AND ${sharingAllowed('?1')}`)
      .bind(userId).first<number>('used');
    return await receipt() ?? (used != null && used >= 3 ? full : unavailable);
  }
  if (action.action === 'revoke_invite') {
    const result = await db.prepare(`UPDATE buddy_invites SET code=NULL,revoke_id=?1
      WHERE id=?2 AND owner_id=?3 AND code IS NOT NULL AND ${sharingAllowed('?3')} AND ${fresh}`)
      .bind(action.id, action.invite_id, userId).run();
    return result.meta.changes ? { ok: true } : await receipt() ?? unavailable;
  }

  const pairId = 'pair_id' in action ? action.pair_id : action.id;
  // Each first statement rechecks access and claims the intent under D1's
  // write lock. An optional dependent statement runs only after that claim.
  // The receipt and optional feed event commit with it or not at all.
  async function save(statement: D1PreparedStatement, failure: Result,
    event?: { recipient: string; kind: BuddyEventKind; day: string }, dependent?: D1PreparedStatement): Promise<Result> {
    const batch = [
      statement,
      ...(dependent ? [dependent] : []),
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

  if (action.action === 'connect') {
    const eligible = inviteMatch('?2', '?3', '?4');
    const available = `${slots('?2')}<3 AND ${slots('i.owner_id')}<3`;
    const between = `((member_id=?2 AND buddy_id=i.owner_id) OR (member_id=i.owner_id AND buddy_id=?2))`;
    const existing = `EXISTS (SELECT 1 FROM buddy_pairs WHERE ${between} AND ${live})`;
    const recent = `EXISTS (SELECT 1 FROM buddy_pairs WHERE ${between} AND created_at>?5)`;
    const args = [action.id, userId, action.code, now, now - oneDay];
    const invite = await db.prepare(`SELECT i.id,i.owner_id,me.timezone,
      ${existing} AS existing, ${recent} AS recent, ${available} AS available
      FROM buddy_invites i JOIN users me ON me.id=?2 WHERE ${eligible}`)
      .bind(...args).first<{ id: string; owner_id: string; timezone: string | null;
        existing: number; recent: number; available: number }>();
    // Another device could have consumed the code for this very intent.
    if (!invite) return await receipt() ?? unavailable;
    if (invite.existing || invite.recent || !invite.available) {
      return await receipt() ?? (invite.existing ? conflict : invite.recent ? limited : full);
    }

    // Only the guarded winner consumes the code. The ID, owner, code, safety
    // checks and both people's remaining slots must still match at commit.
    return save(db.prepare(`INSERT INTO buddy_pairs
      (id,connection_id,member_id,buddy_id,status,missed,upcoming,finished,names,hour,created_at,updated_at,finished_since)
      SELECT ?1,?1,?2,i.owner_id,'pending',?8,?9,?10,?11,?12,?4,?4,CASE WHEN ?10=1 THEN ?4 END
      FROM buddy_invites i WHERE i.id=?6 AND i.owner_id=?7 AND ${eligible} AND ${fresh}
        AND ${available} AND NOT ${existing} AND NOT ${recent}`)
      .bind(...args, invite.id, invite.owner_id, ...preferences(action.settings)), unavailable,
      { kind: 'request', recipient: invite.owner_id, day: buddyLocalTime(invite.timezone, now).date },
      db.prepare('UPDATE buddy_invites SET code=NULL WHERE id=?1 AND changes()>0').bind(invite.id));
  }

  if (action.action === 'request') {
    const eligible = `?2<>?3 AND ${allowed('?2', '?3')} AND ${sharesGroup('?2', '?3')}
      AND NOT EXISTS (SELECT 1 FROM buddy_pairs WHERE member_id=?3 AND buddy_id=?2
        AND connection_id IS NOT NULL AND ${live})`;
    const count = slots('?2');
    const recent = `EXISTS (SELECT 1 FROM buddy_pairs WHERE member_id=?2 AND buddy_id=?3 AND created_at>?4)`;
    const target = await db.prepare(`SELECT timezone, ${count} AS total, ${recent} AS recent
      FROM users WHERE id=?2 AND ${eligible}`).bind(action.id, userId, action.buddy_id, now - oneDay)
      .first<{ timezone: string | null; total: number; recent: number }>();
    if (!target) return unavailable;
    if (target.recent || target.total >= 3) {
      return await receipt() ?? (target.recent ? limited : full);
    }
    return save(db.prepare(`INSERT INTO buddy_pairs
      (id,member_id,buddy_id,status,missed,upcoming,finished,names,hour,created_at,updated_at,finished_since)
      SELECT ?1,?2,?3,'pending',?5,?6,?7,?8,?9,?10,?10,CASE WHEN ?7=1 THEN ?10 END
      WHERE ${eligible} AND ${fresh} AND ${count}<3 AND NOT ${recent}
      ON CONFLICT DO NOTHING`)
      .bind(action.id, userId, action.buddy_id, now - oneDay, ...preferences(action.settings), now),
      conflict, { kind: 'request', recipient: action.buddy_id, day: buddyLocalTime(target.timezone, now).date });
  }

  const pair = await db.prepare(`SELECT p.member_id,p.buddy_id,p.connection_id,p.status,p.accepted_at,u.timezone
    FROM buddy_pairs p JOIN users u ON u.id=p.member_id
    WHERE p.id=?1 AND ?2 IN (p.member_id,p.buddy_id) AND ${BUDDY_ALLOWED}`)
    .bind(pairId, userId).first<{
      member_id: string; buddy_id: string; connection_id: string | null;
      status: string; accepted_at: number; timezone: string | null;
    }>();
  if (!pair) return unavailable;
  const member = userId === pair.member_id;
  const recipient = member ? pair.buddy_id : pair.member_id;
  const day = buddyLocalTime(pair.timezone, now).date;
  const permitted = `p.id=?2 AND p.${member ? 'member_id' : 'buddy_id'}=?3 AND ${BUDDY_ALLOWED} AND ${fresh}`;
  if (action.action === 'confirm') {
    if (member || !pair.connection_id) return unavailable;
    // The recipient opts in with their own settings. Both directions start
    // at this instant, and only one acceptance appears in the requester's feed.
    return save(db.prepare(`INSERT INTO buddy_pairs
      (id,connection_id,member_id,buddy_id,status,missed,upcoming,finished,names,hour,created_at,updated_at,accepted_at,finished_since)
      SELECT ?1,p.connection_id,p.buddy_id,p.member_id,'active',?4,?5,?6,?7,?8,?9,?9,?9,CASE WHEN ?6=1 THEN ?9 END
      FROM buddy_pairs p WHERE ${permitted} AND p.connection_id=p.id AND p.status='pending'
        AND ${slots('p.buddy_id')}<=3 AND ${slots('p.member_id')}<=3
        AND NOT EXISTS (SELECT 1 FROM buddy_pairs other WHERE other.member_id=p.buddy_id
          AND other.buddy_id=p.member_id AND other.${live})`)
      .bind(action.id, pairId, userId, ...preferences(action.settings), now), conflict,
      { kind: 'accepted', recipient, day },
      db.prepare(`UPDATE buddy_pairs SET status='active',accepted_at=?2,updated_at=?2 WHERE id=?1 AND changes()>0`)
        .bind(pairId, now));
  }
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
    if (kind === 'accept' && pair.connection_id) return unavailable;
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
  connection_id: string | null;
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

// Direct connections use the account label from the code preview. An old
// decline/end update must not reveal later profile changes to a former buddy.
// Legacy pairs use only a current shared group's name for this person.
const peer = `JOIN users u ON u.id=CASE WHEN p.member_id=?1 THEN p.buddy_id ELSE p.member_id END`;
const peerName = `CASE WHEN p.connection_id IS NOT NULL AND p.${live} THEN u.display_name ELSE (
  SELECT COALESCE(theirs.display_name,u.display_name) FROM group_members mine JOIN group_members theirs ON theirs.group_id=mine.group_id
  JOIN groups g ON g.id=mine.group_id WHERE mine.user_id=?1 AND theirs.user_id=u.id
  ORDER BY g.created_at,g.id LIMIT 1) END`;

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
  const [people, pairs, updates, invites] = await db.batch<unknown>([
    db.prepare(`SELECT u.id, COALESCE(theirs.display_name,u.display_name) AS name,
      CASE WHEN g.created_by=?1 OR (EXISTS (
        SELECT 1 FROM group_members creator WHERE creator.group_id=g.id AND creator.user_id=g.created_by)
        AND ${allowed('?1', 'g.created_by')}) THEN g.name END AS group_name
      FROM group_members mine JOIN group_members theirs ON theirs.group_id=mine.group_id
      JOIN users u ON u.id=theirs.user_id JOIN groups g ON g.id=mine.group_id
      WHERE mine.user_id=?1 AND u.id<>?1 AND ${allowed('?1', 'u.id')}
        AND NOT EXISTS (SELECT 1 FROM buddy_pairs p WHERE p.${live} AND (
          (p.member_id=?1 AND p.buddy_id=u.id)
          OR (p.connection_id IS NOT NULL AND p.member_id=u.id AND p.buddy_id=?1)))
      ORDER BY g.created_at,g.id,u.id`).bind(userId),
    db.prepare(`SELECT p.id,p.connection_id,p.member_id,p.status,p.missed,p.upcoming,p.finished,p.names,p.hour,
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
    db.prepare(`SELECT id,code,expires_at FROM buddy_invites WHERE owner_id=?1 AND code IS NOT NULL
      AND expires_at>?2 AND ${sharingAllowed('?1')}`).bind(userId, now),
  ]);
  const visible: BuddyPair[] = [];
  for (const row of pairs!.results as PairRow[]) {
    const member = row.member_id === userId;
    const calendar = row.status === 'active' ? calendars.get(row.id) : undefined;
    if (!calendar && row.status === 'active') continue; // accepted after the initial read
    visible.push({
      id: row.id, role: member ? 'member' : 'buddy', status: row.status, name: displayName(row.name),
      ...(row.connection_id ? { connection_id: row.connection_id } : {}),
      settings: { missed: !!row.missed, upcoming: !!row.upcoming, finished: !!row.finished, names: !!row.names, hour: row.hour },
      // The requester keeps the day's receipt. The buddy only gets an
      // outstanding request while the workout is still planned.
      asked_today: !!row.asked_today && (member || calendar?.today.status === 'planned'), nudges_today: row.nudges_today,
      calendar: calendar ? publicCalendar(calendar, row, member) : null,
    });
  }
  // Use the request reference for missing or ambiguous names. Only compare
  // the viewer's own visible connections, never an account-wide directory.
  const labels = new Map<string, string>();
  for (const pair of visible) {
    const connection = pair.connection_id;
    if (!connection) continue;
    if (pair.name === 'Member' || visible.some(other => other.connection_id !== connection && other.name === pair.name)) {
      labels.set(pair.id, pair.name + ' #' + connection.slice(0, 6).toUpperCase());
    }
  }
  for (const pair of visible) pair.name = labels.get(pair.id) ?? pair.name;
  return {
    invite: (invites!.results as BuddyInvite[])[0] ?? null,
    candidates: candidates(people!.results as CandidateRow[]),
    pairs: visible,
    updates: (updates!.results as BuddyUpdate[]).filter(e => {
      const calendar = calendars.get(e.pair_id);
      return calendar ? isCurrentBuddyUpdate(calendar, e.kind, e.day)
        : e.kind === 'request' || e.kind === 'declined' || e.kind === 'ended';
    }).map(e => ({ ...e, name: labels.get(e.pair_id) ?? displayName(e.name) })),
  };
}
