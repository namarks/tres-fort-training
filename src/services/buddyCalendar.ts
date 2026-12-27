import type { BuddyCalendar } from '../buddies';
import { buddyClock, buddyDates, buddyDay, type BuddyPlan, type BuddySession } from '../buddyCalendar';
import { GARMIN_ACTIVITY_SQL } from '../dataAttribution';
import { parsePlanSnapshot } from '../planSnapshots';
import { parsePlanMeta } from '../types';

interface PlanStamp {
  id: string;
  created_at: number;
  updated_at: number;
  meta: string | null;
}
type SessionEvidence = Omit<BuddySession, 'assigned'> & { assigned_at: number | null };
type Activity = { date: string; shared: number; completed_at: number | null };
type Event = { date: string; synced_at: number };
type Version = { version: number; created_at: number };

/** Only changed plans require history. Find the last recorded version on
 * each local date, then read just those documents once (at most six).
 * A baseline captured by the first edit proves nothing about earlier days. */
async function historicalPlans(
  db: D1Database, memberId: string, planId: string, dates: string[],
  versions: Version[], local: ReturnType<typeof buddyClock>,
) {
  const byDate = new Map<string, BuddyPlan>();
  const stamps = versions.map(v => ({ version: v.version, date: local(v.created_at).date }));
  const wanted = new Map<string, number>();
  for (const date of dates) {
    const stamp = stamps.find(v => v.date <= date);
    if (stamp) wanted.set(date, stamp.version);
  }
  if (!wanted.size) return byDate;
  const rows = await db.prepare(`SELECT version,document FROM plan_snapshots
      WHERE user_id=?1 AND plan_id=?2 AND version IN (SELECT value FROM json_each(?3))`)
    .bind(memberId, planId, JSON.stringify([...new Set(wanted.values())]))
    .all<{ version: number; document: string }>();
  for (const row of rows.results) {
    try {
      const snapshot = parsePlanSnapshot(row.document);
      const names = new Map(snapshot.workouts.filter(w => w.archived_at == null).map(w => [w.id, w.name]));
      const plan = { id: planId, names, meta: parsePlanMeta(snapshot.plan.meta) };
      for (const [date, version] of wanted) if (version === row.version) byDate.set(date, plan);
    } catch {
      // Unsupported or missing evidence must not produce a missed-workout alert.
    }
  }
  return byDate;
}

// Match the resulting session generation, not just its reusable id. REST
// records the session id in result and the assignment in args. MCP and
// moves store the resulting row in result. Truncated or legacy receipts
// without the exact attempt are not proof of a dated commitment.
const assignmentTime = `CASE WHEN s.workout_id IS NOT NULL AND s.kind='planned' AND s.partner_workout_id IS NULL THEN (
  SELECT MIN(a.created_at) FROM audit_log a
  WHERE a.user_id=s.user_id AND a.actor IN ('ios','web','android','mcp')
    AND a.created_at>=s.created_at AND a.tool IN ('set_planned_session','move_calendar_workout')
    AND CASE
      WHEN a.tool='move_calendar_workout' AND json_valid(a.result) THEN
        json_extract(a.result,'$.acknowledgement.to.id')=s.id
        AND json_extract(a.result,'$.acknowledgement.to.attempt')=s.attempt
        AND json_extract(a.result,'$.acknowledgement.to.workout_id')=s.workout_id
      WHEN a.tool='set_planned_session' AND a.actor='mcp' AND json_valid(a.result) THEN
        json_extract(a.result,'$.ok')=1 AND json_extract(a.result,'$.session.id')=s.id
        AND json_extract(a.result,'$.session.attempt')=s.attempt
        AND json_extract(a.result,'$.session.workout_id')=s.workout_id
      WHEN a.tool='set_planned_session' AND a.actor<>'mcp' AND a.result=s.id AND json_valid(a.args) THEN
        json_extract(a.args,'$.date')=s.date AND json_extract(a.args,'$.slot')=s.slot
        AND json_extract(a.args,'$.attempt')=s.attempt AND json_extract(a.args,'$.workout_id')=s.workout_id
    END
) END`;

/** Internal to the two participants' authorized read and notification flows.
 * Callers enforce pairing and the name preference. Only calendar goes on the
 * wire. The two times support a completion after a nudge, including overnight. */
export async function buddyCalendarEvidence(db: D1Database, memberId: string, now: number, since?: number) {
  const zone = await db.prepare('SELECT timezone FROM users WHERE id=?1').bind(memberId).first<string>('timezone');
  const local = buddyClock(zone);
  const { date, hour } = local(now);
  const { dates, monday, yesterday } = buddyDates(date);
  const accepted = since == null ? undefined : local(since).date;
  const first = dates.find(d => !accepted || d >= accepted) ?? date;
  // A move leaves a skipped session behind. Only a receipt for that exact
  // attempt proves a move: the same template on another date is common.
  const rows = await db.batch<unknown>([
    db.prepare(`SELECT id,created_at,updated_at,meta FROM plans WHERE user_id=?1 AND status='active'`).bind(memberId),
    db.prepare(`SELECT w.id,w.name FROM workouts w JOIN plans p ON p.id=w.plan_id
      WHERE p.user_id=?1 AND p.status='active' AND w.archived_at IS NULL`).bind(memberId),
    db.prepare(`SELECT s.date,s.slot,s.kind,s.workout_id,s.status,s.updated_at,s.completed_at,
        ${assignmentTime} AS assigned_at,
        CASE WHEN s.status='skipped' AND s.slot=0 THEN EXISTS (
          SELECT 1 FROM audit_log a WHERE a.user_id=s.user_id AND a.tool='move_calendar_workout'
          AND a.actor IN ('ios','web','android') AND a.created_at BETWEEN s.created_at AND s.updated_at
          AND json_valid(a.result) AND json_extract(a.result,'$.acknowledgement.from.id')=s.id
          AND json_extract(a.result,'$.acknowledgement.from.attempt')=s.attempt
        ) ELSE 0 END AS moved
      FROM sessions s WHERE s.user_id=?1 AND s.date BETWEEN ?2 AND ?3 AND s.status<>'discarded'
      ORDER BY s.date,s.slot`).bind(memberId, first, date),
    // Imported activity is evidence only. Unknown or unshareable sources
    // suppress false misses. Don't select even their timestamps or names.
    db.prepare(`WITH actuals AS (
      SELECT date, CASE WHEN ${GARMIN_ACTIVITY_SQL} THEN 0
        WHEN source IN ('recording','intervals','fit','manual') THEN 1
        WHEN source IN ('healthkit','health_connect') AND
             (SELECT share_health_activities FROM users WHERE id=?1)=1 THEN 1
        ELSE 0 END AS shared,
        CASE WHEN elapsed_time_sec>0 THEN start_date_utc_ms + elapsed_time_sec*1000 END AS finished
      FROM external_activities WHERE user_id=?1 AND date BETWEEN ?2 AND ?3 AND deleted_at IS NULL AND canonical=1
      UNION ALL
      SELECT date,1,logged_at FROM activities WHERE user_id=?1 AND date BETWEEN ?2 AND ?3 AND deleted_at IS NULL
    ) SELECT date,MAX(shared) AS shared,MIN(CASE WHEN shared=1 THEN finished END) AS completed_at
      FROM actuals GROUP BY date`).bind(memberId, first, date),
    db.prepare(`SELECT date,MIN(synced_at) AS synced_at FROM external_events WHERE user_id=?1
      AND date BETWEEN ?2 AND ?3 AND source='intervals' AND deleted_at IS NULL GROUP BY date`).bind(memberId, first, date),
    // Read only lightweight version stamps from this week plus the one
    // preceding it. The eight-day margin covers DST and Monday's Sunday.
    db.prepare(`SELECT s.version,s.created_at FROM plans p JOIN plan_snapshots s ON s.plan_id=p.id AND s.user_id=p.user_id
      WHERE p.user_id=?1 AND p.status='active' AND p.updated_at>=?2
        AND s.version>=COALESCE((SELECT version FROM plan_snapshots
          WHERE user_id=p.user_id AND plan_id=p.id AND created_at<?2 ORDER BY version DESC LIMIT 1),0)
      ORDER BY s.version DESC`).bind(memberId, now - 8 * 86400000),
  ]);
  const active = rows[0]!.results[0] as PlanStamp | undefined;
  const names = new Map((rows[1]!.results as { id: string; name: string }[]).map(w => [w.id, w.name]));
  const sessions = (rows[2]!.results as SessionEvidence[]).map(({ assigned_at, ...s }) => ({
    ...s, assigned: assigned_at != null && local(assigned_at).date <= s.date,
  }));
  const activities = rows[3]!.results as Activity[];
  const events = rows[4]!.results as Event[];
  const versions = rows[5]!.results as Version[];
  const current = active && { id: active.id, meta: parsePlanMeta(active.meta), names };
  const changed = active && local(active.updated_at).date;
  const created = active && local(active.created_at).date;
  const history = active && changed && first < changed
    ? await historicalPlans(db, memberId, active.id, dates.filter(d => d >= first && d < changed), versions, local)
    : new Map<string, BuddyPlan>();
  const summary: BuddyCalendar = {
    date, hour, planned: 0, done: 0, today: { status: 'silent', name: null }, yesterday: { status: 'silent', name: null },
  };
  let completedAt: number | null = null;
  let yesterdayCompletedAt: number | null = null;
  for (const day of dates) {
    if (day < first || (since != null && since > now) || !created || day < created) continue;
    // A trip can be added retroactively. The saved schedule and today's
    // availability must both permit a check-in for the historical date.
    if (current?.meta.trips?.some(t => t.start <= day && day <= t.end)) continue;
    const onDate = sessions.filter(s => s.date === day);
    // Date-specific assignments are outside the versioned tree. Never
    // infer a historical commitment from a later change to that date.
    if (onDate.some(s => (s.status === 'planned' || s.status === 'skipped') && local(s.updated_at).date > day)) continue;
    const evidence = buddyDay({
      date: day, today: date, plan: changed && day < changed ? history.get(day) : current,
      sessions: onDate, activities: activities.filter(a => a.date === day),
      event: events.some(e => e.date === day && local(e.synced_at).date <= day),
      acceptedAt: accepted === day ? since : undefined,
    });
    if (day === date) {
      summary.today = evidence.day;
      completedAt = evidence.completedAt;
    } else if (day === yesterday) {
      summary.yesterday = evidence.day;
      yesterdayCompletedAt = evidence.completedAt;
    }
    if (day >= monday && evidence.day.status !== 'rest' && evidence.day.status !== 'silent') {
      summary.planned++;
      if (evidence.day.status === 'done') summary.done++;
    }
  }
  return { calendar: summary, completedAt, yesterdayCompletedAt };
}

export async function buddyCalendar(db: D1Database, memberId: string, now: number, since?: number): Promise<BuddyCalendar> {
  return (await buddyCalendarEvidence(db, memberId, now, since)).calendar;
}
