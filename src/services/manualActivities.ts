// A member's own record is the receipt. Provider copying is optional, and
// can never turn a committed log into a failed save or create a second log.
import type { AppClient, Env, ExternalActivityRow } from '../types';
import { enduranceAlias, intervalsTypeFor } from '../enduranceActivity';
import { manualKind, parseManualActivity } from '../manualActivity';
import { sportLabel } from '../sports';
import { effectiveLoadFor, refreshActivityLoads } from './activityLoad';
import { listAthleteThresholds } from './athleteThresholds';
import { TRES_FORT_ACTIVITY_PREFIX, type EnduranceActivityInput } from './intervalsActivityWrite';

type Actor = AppClient | 'mcp';
type CopyStatus = 'copied' | 'unconfirmed' | 'not_connected' | 'not_requested';
type Copy = (db: D1Database, env: Env, userId: string, input: EnduranceActivityInput,
  generation: number | null) => Promise<CopyStatus>;

// A retry can cross a client upgrade. Keep legacy provider-only UUIDs
// reserved too, including tombstones, when the provider echoed the marker.
export function legacyProviderClaim(uuid: '?1' | '?3') {
  return `SELECT 1 FROM external_activities WHERE user_id=?2 AND source='intervals'
    AND instr(raw, '${TRES_FORT_ACTIVITY_PREFIX}') > 0
    AND (CASE WHEN json_valid(raw) THEN json_extract(raw,'$.external_id') END)
        = ('${TRES_FORT_ACTIVITY_PREFIX}' || ${uuid}) COLLATE NOCASE`;
}

/** Keep the receipt internal and provide notes only to the member. */
export function memberActivity(row: ExternalActivityRow): ExternalActivityRow {
  if (row.source !== 'manual') return row;
  const request = row.raw ? JSON.parse(row.raw).request : null;
  return { ...row, raw: null, manual_notes: request?.notes ?? null };
}

function attribution(
  db: D1Database, userId: string, actor: Actor, activityId: string,
  tool: 'log_activity' | 'delete_activity', message: string, at: number,
) {
  // Each step follows the preceding conditional change inside one D1 batch.
  const statements = [db.prepare(`INSERT INTO audit_log (id,user_id,actor,tool,args,result,created_at)
    SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE changes()=1`)
    .bind(crypto.randomUUID(), userId, actor, tool, JSON.stringify({ activity_id: activityId }), message, at)];
  if (actor === 'mcp') {
    statements.push(db.prepare(`INSERT INTO notes (id,user_id,scope,ref_id,author,body,created_at)
      SELECT ?1,?2,'plan',NULL,'coach',?3,?4 WHERE changes()=1`)
      .bind(crypto.randomUUID(), userId, message, at));
  }
  return statements;
}

/** Resolve omitted MCP date/time to the first call's values on an explicit retry. */
export async function manualActivityTime(db: D1Database, userId: string, uuid: string) {
  return db.prepare(`SELECT date, json_extract(raw,'$.request.start_time') AS start_time
    FROM external_activities WHERE id=?1 AND user_id=?2 AND source='manual'`)
    .bind(`manual:${userId}:${uuid}`, userId).first<{ date: string; start_time: string }>();
}

export function createManualActivityService(copy: Copy) {
  return async function logManualActivity(
    db: D1Database, env: Env, userId: string, body: Record<string, unknown>, actor: Actor,
  ) {
    // Only a live coach request can request a copy without a queued generation.
    const parsed = parseManualActivity(body, actor !== 'mcp');
    if (!parsed.input) return parsed;
    const a = parsed.input;
    const id = `manual:${userId}:${a.id}`;
    const kind = manualKind(a.sport);
    const alias = enduranceAlias(a.sport);
    const mapping = alias && intervalsTypeFor(alias, a.indoor);
    const name = a.title ?? mapping?.label ?? sportLabel(a.sport)!;
    const local = Date.parse(`${a.date}T${a.start_time}:00Z`);
    // Score before accepting the write. A post-commit refresh below handles
    // a concurrent threshold change without making the ACK depend on it.
    const score = effectiveLoadFor({
      date: a.date, kind, sport: a.sport, moving_time_sec: a.duration_s, elapsed_time_sec: a.duration_s,
      distance_m: a.distance_m, average_hr: a.avg_hr, effort: a.effort,
      weighted_avg_watts: null, stream_np_w: null, stream_hr_rms: null, stream_hr_sec: null,
      training_load: null, intensity: null,
    }, await listAthleteThresholds(db, userId));
    const now = Date.now();
    const initial: CopyStatus = a.copy_to_intervals ? 'unconfirmed' : 'not_requested';
    const raw = JSON.stringify({ request: a, intervals_copy: initial });
    const statements = [
      db.prepare(`INSERT INTO external_activities
        (id,user_id,source,external_id,date,start_date_local_ms,kind,sport,name,moving_time_sec,elapsed_time_sec,
         distance_m,average_hr,effort,calories,raw,synced_at,effective_load,effective_intensity,load_method)
        SELECT ?1,?2,'manual',?3,?4,?5,?6,?7,?8,?9,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18
        WHERE EXISTS (SELECT 1 FROM users WHERE id=?2)
          AND NOT EXISTS (SELECT 1 FROM account_deletion_receipts WHERE user_id=?2)
          AND NOT EXISTS (SELECT 1 FROM activities WHERE user_id=?2 AND id=?3 COLLATE NOCASE)
          AND NOT EXISTS (${legacyProviderClaim('?3')})
        ON CONFLICT(id) DO NOTHING`).bind(
        id, userId, a.id, a.date, local, kind, a.sport, name, a.duration_s, a.distance_m, a.avg_hr,
        a.effort, a.calories, raw, now, score?.load ?? null, score?.intensity ?? null, score?.method ?? null),
      ...attribution(db, userId, actor, id, 'log_activity', `Logged activity: ${name} on ${a.date}.`, now),
    ];
    if (a.swim_location) {
      // An aggregate count is not a set of timed laps. Store it separately.
      const detail = { location: a.swim_location, pool_unit: a.pool_unit, pool_length_m: a.pool_length_m,
        strokes: null, lengths: [], sets: [] };
      statements.push(db.prepare(`INSERT INTO activity_swims
        (activity_id,user_id,location,pool_length_m,pool_unit,length_count,detail,created_at)
        SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE changes()=1`)
        .bind(id, userId, a.swim_location, a.pool_length_m, a.pool_unit, a.lengths ?? 0, JSON.stringify(detail), now));
    }
    statements.push(db.prepare(`SELECT raw,deleted_at FROM external_activities
      WHERE id=?1 AND user_id=?2 AND source='manual'`).bind(id, userId));
    const results = await db.batch<{ raw: string; deleted_at: number | null }>(statements);
    const existing = results.at(-1)?.results[0];
    if (!existing || existing.deleted_at !== null) return { error: 'activity_conflict' as const };
    const receipt = JSON.parse(existing.raw);
    if (JSON.stringify(receipt.request) !== JSON.stringify(a)) return { error: 'activity_conflict' as const };
    const deduplicated = results[0]!.meta.changes === 0;
    let status: CopyStatus = receipt.intervals_copy;
    // Only the insert winner may send a copy. A retransmission, even one
    // after a provider timeout, must never blindly repeat a remote POST.
    if (!deduplicated && a.copy_to_intervals && mapping) {
      try {
        status = await copy(db, env, userId, {
          activity_id: a.id, date: a.date, start_time: a.start_time, mapping, name,
          duration_s: a.duration_s, distance_m: a.distance_m, avg_hr: a.avg_hr,
          calories: a.calories, notes: null,
        }, a.copy_generation);
        if (status !== initial) {
          await db.prepare(`UPDATE external_activities SET raw=?3, synced_at=MAX(synced_at+1,?4)
            WHERE id=?1 AND user_id=?2 AND source='manual' AND deleted_at IS NULL`)
            .bind(id, userId, JSON.stringify({ request: a, intervals_copy: status }), Date.now()).run();
        }
      } catch { /* Still saved. A missing confirmation is not permission to resend. */ }
    }
    try {
      await refreshActivityLoads(db, userId, { fromDate: a.date, toDate: a.date });
    } catch { /* The initial score is durable; the next refresh can reconcile. */ }
    return {
      ok: true as const, destination: 'tres_fort' as const, activity_id: id, deduplicated,
      intervals_copy: status, sport: a.sport, date: a.date, duration_s: a.duration_s,
      distance_m: a.distance_m, name,
    };
  };
}

export async function deleteManualActivity(db: D1Database, userId: string, id: string, actor: Actor) {
  const now = Date.now();
  const [result] = await db.batch([
    db.prepare(`UPDATE external_activities SET deleted_at=MAX(synced_at+1,?3), synced_at=MAX(synced_at+1,?3)
      WHERE id=?1 AND user_id=?2 AND source='manual' AND deleted_at IS NULL`).bind(id, userId, now),
    ...attribution(db, userId, actor, id, 'delete_activity', `Deleted activity ${id} from Très Fort.`, now),
  ]);
  return result!.meta.changes === 1;
}
