// Which stretches of the member's runs were walked (migration 0086,
// docs/plans/run-detail-charts P9), from the GPS routes Tres Fort keeps,
// a `.fit` file the member imported and the rules in src/runParts.ts. Totals are never changed. A changed row
// advances synced_at so /api/state deltas deliver it. This service owns its
// SQL and never imports the db.ts facade.

import { parseStoredRoute } from '../activityRoute';
import { buildActivityStreams, trackFromRoute } from '../activityStreams';
import { diagnosticErrorType } from '../errors';
import { distancePointsFromStreams, RUN_PARTS_RULES, runPartsKey, scaleRunParts, storedRunParts } from '../runParts';
import type { ExternalActivityRow } from '../types';

/** Runs looked at in one pass: each decodes a whole route. */
export const RUN_PARTS_PER_PASS = 10;
/** Members one hourly tick fills in older runs for. */
export const RUN_PARTS_MEMBERS_PER_TICK = 5;

/**
 * Whether `copy` (an alias of external_activities) is an imported `.fit` file
 * hidden behind the intervals.icu run `shown`, with parts that fit its
 * totals. The file's own distance records then say what was walked, and
 * intervals.icu isn't asked. A Garmin copy is left out: its data stays on its
 * own row, and intervals.icu has the same run's distance.
 */
export const fileCopyOfRunSQL = (copy: string, shown: string) => `
  ${copy}.duplicate_of = ${shown}.id AND ${copy}.user_id = ${shown}.user_id
  AND ${copy}.source = 'fit' AND ${copy}.run_parts_key IS NOT NULL
  AND ${shown}.source = 'intervals' AND ${shown}.kind = 'run' AND ${shown}.deleted_at IS NULL
  AND ABS(${copy}.moving_time_sec - ${shown}.moving_time_sec) <= ${RUN_PARTS_RULES.totalsTolerance} * ${shown}.moving_time_sec
  AND ABS(${copy}.distance_m - ${shown}.distance_m) <= ${RUN_PARTS_RULES.totalsTolerance} * ${shown}.distance_m`;

export interface RunPartsRow {
  id: string;
  moving_time_sec: number | null;
  distance_m: number | null;
}

/** Advance synced_at so clients that already synced this row see the change. */
const BUMP = `CASE WHEN deleted_at IS NOT NULL THEN synced_at WHEN ?3 > synced_at THEN ?3 ELSE synced_at + 1 END`;

/** Store a run's parts, unless its totals changed since they were found.
 * Clients hear of it only when the parts themselves changed. */
export function keepRunPartsStatement(
  db: D1Database, userId: string, row: RunPartsRow, found: { parts: string | null; key: string }, now = Date.now(),
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE external_activities
          SET synced_at = CASE WHEN run_parts IS ?4 THEN synced_at ELSE ${BUMP} END,
              run_parts = ?4, run_parts_key = ?5
        WHERE id = ?1 AND user_id = ?2 AND moving_time_sec IS ?6 AND distance_m IS ?7`,
    )
    .bind(row.id, userId, now, found.parts, found.key, row.moving_time_sec, row.distance_m);
}

/**
 * Find the parts of the member's shown runs whose stored route, totals or
 * rules changed since they were last looked at, newest first and at most
 * RUN_PARTS_PER_PASS of them, so older history fills in over a few passes.
 * The route is the run's own or that of a copy dedup hid behind it, a run
 * recorded in the app first (as getActivityRoute picks it). An intervals.icu
 * run with no route takes the parts of the `.fit` file hidden behind it. The member's
 * correction moves with the workout across dedup, both ways, like an effort
 * rating. Best effort: the run is already stored, so a failure is logged and
 * the next pass tries again. Returns how many runs it looked at.
 */
export async function refreshRunParts(
  db: D1Database,
  userId: string,
  window: { fromDate?: string; toDate?: string } = {},
  now = Date.now(),
): Promise<number> {
  try {
    return await findDueRunParts(db, userId, window, now);
  } catch (error) {
    console.warn({ event: 'run_parts_failed', error_type: diagnosticErrorType(error) });
    return 0;
  }
}

async function findDueRunParts(
  db: D1Database, userId: string, window: { fromDate?: string; toDate?: string }, now: number,
): Promise<number> {
  await db.batch([
    db
      .prepare(
        `UPDATE external_activities SET pace_basis = 'whole', synced_at = ${BUMP}
          WHERE user_id = ?2 AND pace_basis IS NULL AND deleted_at IS NULL
            AND id IN (SELECT c.duplicate_of FROM external_activities c
                        WHERE c.user_id = ?1 AND c.pace_basis IS NOT NULL AND c.duplicate_of IS NOT NULL)`,
      )
      .bind(userId, userId, now),
    db
      .prepare(
        `UPDATE external_activities SET pace_basis = 'whole'
          WHERE user_id = ?1 AND pace_basis IS NULL AND duplicate_of IS NOT NULL
            AND duplicate_of IN (SELECT w.id FROM external_activities w
                                  WHERE w.user_id = ?1 AND w.pace_basis IS NOT NULL AND w.deleted_at IS NULL)`,
      )
      .bind(userId),
  ]);
  const { results } = await db
    .prepare(
      `SELECT t.id, t.moving_time_sec, t.distance_m, t.run_parts_key, r.activity_id AS route_id, r.created_at
         FROM activity_routes r
         JOIN external_activities a ON a.id = r.activity_id AND a.user_id = r.user_id
         JOIN external_activities t ON t.id = COALESCE(a.duplicate_of, a.id) AND t.user_id = r.user_id
        WHERE r.user_id = ?1 AND t.kind = 'run' AND t.deleted_at IS NULL
          AND t.date >= ?2 AND t.date <= ?3
        ORDER BY t.date DESC, t.start_date_local_ms DESC, t.id, a.source = 'recording' DESC, a.id = t.id DESC, a.id`,
    )
    .bind(userId, window.fromDate ?? '0000-01-01', window.toDate ?? '9999-12-31')
    .all<RunPartsRow & { run_parts_key: string | null; route_id: string; created_at: number }>();
  const routed = new Set(results.map((row) => row.id));
  const files = await db
    .prepare(
      `SELECT t.id, t.moving_time_sec, t.distance_m, t.run_parts_key,
              c.id AS copy_id, c.run_parts AS copy_parts, c.run_parts_key AS copy_key
         FROM external_activities c
         JOIN external_activities t ON ${fileCopyOfRunSQL('c', 't')}
        WHERE c.user_id = ?1 AND t.date >= ?2 AND t.date <= ?3
        ORDER BY t.date DESC, t.id, c.id DESC`,
    )
    .bind(userId, window.fromDate ?? '0000-01-01', window.toDate ?? '9999-12-31')
    .all<RunPartsRow & { run_parts_key: string | null; copy_id: string; copy_parts: string | null; copy_key: string }>();
  let copied = 0;
  // `c.id DESC`: the last of several files is written, always the same one.
  for (const row of new Map(files.results.map((f) => [f.id, f])).values()) {
    if (routed.has(row.id)) continue;
    const key = runPartsKey(`${row.copy_id}#${row.copy_key}`, row);
    if (row.run_parts_key === key) continue;
    await keepRunPartsStatement(db, userId, row, { parts: scaleRunParts(row.copy_parts, row), key }, now).run();
    copied += 1;
  }
  const seen = new Set<string>();
  const due: { row: RunPartsRow; routeId: string; track: string }[] = [];
  for (const row of results) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const track = `${row.route_id}@${row.created_at}`;
    if (row.run_parts_key === runPartsKey(track, row)) continue;
    due.push({ row, routeId: row.route_id, track });
    if (due.length === RUN_PARTS_PER_PASS) break;
  }
  for (const { row, routeId, track } of due) {
    const stored = await db.prepare('SELECT route FROM activity_routes WHERE activity_id = ?1 AND user_id = ?2')
      .bind(routeId, userId).first<{ route: string }>();
    const route = stored ? parseStoredRoute(stored.route) : null;
    const points = route ? distancePointsFromStreams(buildActivityStreams(trackFromRoute(route))) : [];
    await keepRunPartsStatement(db, userId, row, storedRunParts(track, points, row), now).run();
  }
  return due.length + copied;
}

/**
 * Fill in the parts of runs stored before Tres Fort looked for walks. Any
 * write or sync does it for its own member; this hourly pass does it for a
 * member with neither, such as one who hasn't connected intervals.icu. A run
 * looked at always gets a key, so the work ends. Members are taken at random
 * so one that fails can't hold the rest back. Returns how many it looked at.
 */
export async function backfillRunParts(db: D1Database): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT r.user_id
         FROM activity_routes r
         JOIN external_activities a ON a.id = r.activity_id AND a.user_id = r.user_id
         JOIN external_activities t ON t.id = COALESCE(a.duplicate_of, a.id) AND t.user_id = r.user_id
        WHERE t.kind = 'run' AND t.deleted_at IS NULL AND t.run_parts_key IS NULL
        ORDER BY random() LIMIT ?1`,
    )
    .bind(RUN_PARTS_MEMBERS_PER_TICK)
    .all<{ user_id: string }>();
  for (const { user_id } of results) await refreshRunParts(db, user_id);
  return results.length;
}

/**
 * The member's correction of which pace a run leads with: 'whole' takes
 * nothing for a walk, null follows what was found. Written to the shown run
 * and to the copies dedup hid behind it, so it survives a dedup change
 * either way. Null when the member has no such live run, else the row as it
 * now stands.
 */
export async function setActivityPaceBasis(
  db: D1Database, userId: string, activityId: string, basis: 'whole' | null, now = Date.now(),
): Promise<ExternalActivityRow | null> {
  const target = await db
    .prepare(`SELECT id FROM external_activities WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL AND kind = 'run'`)
    .bind(activityId, userId)
    .first<{ id: string }>();
  if (!target) return null;
  await db
    .prepare(
      `UPDATE external_activities SET pace_basis = ?4, synced_at = ${BUMP}
        WHERE user_id = ?2 AND (id = ?1 OR duplicate_of = ?1) AND pace_basis IS NOT ?4`,
    )
    .bind(target.id, userId, now, basis)
    .run();
  return db
    .prepare('SELECT * FROM external_activities WHERE id = ?1 AND user_id = ?2')
    .bind(target.id, userId)
    .first<ExternalActivityRow>();
}
