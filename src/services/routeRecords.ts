// Private route records. All entry points are exposed through db.ts; neither
// routes nor the matcher own SQL. GETs only read stored evidence.
import { asEncodedRoute, decodeRoute, type EncodedRoute } from '../activityRoute';
import { buildRouteCourse, matchRouteCourse, ROUTE_MATCHER_VERSION, type RouteCourseSelection } from '../routeRecords';
import type { Env } from '../types';
import type { IntervalsRouteResult } from './intervalsRoute';

type Sport = 'run' | 'ride';
interface ActivityRow {
  id: string; user_id: string; source: string; external_id: string; date: string; kind: string;
  raw: string | null; synced_at: number; start_date_utc_ms: number | null; start_date_local_ms: number | null; deleted_at: number | null; duplicate_of: string | null;
}
interface CourseRow {
  id: string; owner_id: string; name: string; sport: Sport; kind: 'section' | 'loop';
  geometry: string; distance_m: number; creation_receipt: string; created_at: number; deleted_at: number | null;
}
export interface RouteRecordCourse {
  id: string; owner_id: string; name: string; sport: Sport; kind: 'section' | 'loop';
  points: { lat: number; lon: number }[]; distance_m: number; created_at: number; is_owner: boolean;
}
export interface RouteRecordAttempt {
  id: string; activity_id: string; date: string; start_ms: number; end_ms: number; elapsed_ms: number;
  excluded: boolean; evidence_hash: string; exclusion_version: number;
}
export interface RouteRecordEvidence {
  activity_id: string; sport: Sport; source: string; route: EncodedRoute;
  evidence_hash: string; timing: 'recorded' | 'unavailable';
}
interface Evidence extends RouteRecordEvidence {
  canonical: ActivityRow; actual: ActivityRow; localRoute: string | null;
}
interface AttemptRow extends Omit<RouteRecordAttempt, 'excluded'> {
  user_id: string; source_activity_id: string; source: string; canonical_revision: string; source_revision: string;
  local_route_hash: string | null; matcher_version: number; ordinal: number; excluded: number; checked_at: number;
}
interface Dependencies {
  getActivityRoute(db: D1Database, userId: string, id: string): Promise<{
    activity_id: string; source: string; route: EncodedRoute | null;
  } | null>;
  getIntervalsActivityRoute(db: D1Database, env: Env, userId: string, id: string): Promise<IntervalsRouteResult>;
  visibleGroupMembers(db: D1Database, groupId: string, userId: string): Promise<{ user_id: string; display_name: string }[]>;
}
export class RouteRecordError extends Error {
  constructor(public status: 400 | 404 | 409 | 503, message: string, public attempt?: RouteRecordAttempt) { super(message); }
}
const alive = (user: string) => `EXISTS (SELECT 1 FROM users WHERE id=${user})
  AND NOT EXISTS (SELECT 1 FROM account_deletion_intents WHERE user_id=${user})
  AND NOT EXISTS (SELECT 1 FROM account_deletion_receipts WHERE user_id=${user})`;
// c is a course; ?2 is the viewer. This predicate is also evaluated inside
// every write batch, closing authorization races with departure or blocking.
const ACCESS = `c.deleted_at IS NULL AND ${alive('?2')} AND ${alive('c.owner_id')} AND (c.owner_id=?2 OR EXISTS (
  SELECT 1 FROM route_record_groups p
  JOIN group_members viewer ON viewer.group_id=p.group_id AND viewer.user_id=?2
  JOIN group_members author ON author.group_id=p.group_id AND author.user_id=c.owner_id
  WHERE p.course_id=c.id
    AND NOT EXISTS (SELECT 1 FROM group_sharing_restrictions r WHERE r.user_id=c.owner_id AND r.active=1)
    AND NOT EXISTS (SELECT 1 FROM group_member_blocks b WHERE b.active=1 AND
      ((b.blocker_id=?2 AND b.blocked_id=c.owner_id) OR (b.blocker_id=c.owner_id AND b.blocked_id=?2)))
))`;
const accessible = `EXISTS (SELECT 1 FROM route_record_courses c WHERE c.id=?1 AND ${ACCESS})`;
const owns = `${accessible} AND EXISTS (SELECT 1 FROM route_record_courses WHERE id=?1 AND owner_id=?2)`;
const allowedSource = (source: string) => ['intervals', 'recording', 'healthkit', 'health_connect', 'fit'].includes(source);
const revision = (a: ActivityRow) => JSON.stringify([a.source, a.external_id, a.date, a.kind, a.raw, a.start_date_utc_ms, a.start_date_local_ms, a.deleted_at, a.duplicate_of]);
async function hash(value: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
    .map(b => b.toString(16).padStart(2, '0')).join('');
}
const serializeCourse = (c: CourseRow, userId: string): RouteRecordCourse => ({
  id: c.id, owner_id: c.owner_id, name: c.name, sport: c.sport, kind: c.kind,
  points: JSON.parse(c.geometry), distance_m: c.distance_m, created_at: c.created_at, is_owner: c.owner_id === userId,
});
const serializeAttempt = (a: AttemptRow): RouteRecordAttempt => ({
  id: a.id, activity_id: a.activity_id, date: a.date, start_ms: a.start_ms, end_ms: a.end_ms,
  elapsed_ms: a.elapsed_ms, excluded: a.excluded === 1, evidence_hash: a.evidence_hash, exclusion_version: a.exclusion_version,
});
function audit(db: D1Database, userId: string, actor: string, operation: string, courseId: string) {
  return db.prepare(`INSERT INTO audit_log (id,user_id,actor,tool,args,result,created_at)
    SELECT ?1,?2,?3,?4,?5,'{}',?6 WHERE changes()>0`)
    .bind(crypto.randomUUID(), userId, actor, operation, JSON.stringify({ course_id: courseId }), Date.now());
}
async function courseFor(db: D1Database, userId: string, courseId: string): Promise<CourseRow> {
  const c = await db.prepare(`SELECT c.* FROM route_record_courses c WHERE c.id=?1 AND ${ACCESS}`)
    .bind(courseId, userId).first<CourseRow>();
  if (!c) throw new RouteRecordError(404, 'Route record not found');
  return c;
}
function parseCursor(cursor: string | undefined, courseId: string, userId: string): string {
  if (!cursor) return '';
  if (cursor.length > 1500) throw new RouteRecordError(400, 'Invalid history cursor');
  try {
    const c = JSON.parse(atob(cursor));
    if (c.course === courseId && c.user === userId && typeof c.after === 'string' && c.after.length < 500) return c.after;
  } catch { /* Invalid cursors cannot restart or redirect a scan. */ }
  throw new RouteRecordError(400, 'Invalid history cursor');
}
const cursorFor = (course: string, user: string, after: string) => btoa(JSON.stringify({ course, user, after }));

export function createRouteRecordService(deps: Dependencies) {
  async function evidence(db: D1Database, env: Env, userId: string, activityId: string): Promise<Evidence | null> {
    const canonical = await db.prepare(`SELECT * FROM external_activities WHERE id=?1 AND user_id=?2
      AND deleted_at IS NULL AND duplicate_of IS NULL AND ${alive('?2')}`).bind(activityId, userId).first<ActivityRow>();
    if (!canonical || !allowedSource(canonical.source) || !['run', 'ride'].includes(canonical.kind)) return null;
    let kept = await deps.getActivityRoute(db, userId, activityId);
    // A recording without GPS must not hide a usable Health route behind the
    // same canonical activity, nor suppress the provider's real GPS track.
    if (!kept?.route) {
      const other = await db.prepare(`SELECT a.id,a.source,r.route FROM external_activities a
        JOIN activity_routes r ON r.activity_id=a.id AND r.user_id=a.user_id
        WHERE a.user_id=?1 AND (a.id=?2 OR a.duplicate_of=?2)
          AND (a.deleted_at IS NULL OR a.duplicate_of=?2)
          AND a.source IN ('recording','healthkit','health_connect')
        ORDER BY a.id=?2 DESC,a.id LIMIT 1`).bind(userId, activityId)
        .first<{ id: string; source: string; route: string }>();
      if (other) {
        let route: EncodedRoute | null = null;
        try { route = asEncodedRoute(JSON.parse(other.route)); } catch { /* corrupt route is unavailable */ }
        kept = { activity_id: other.id, source: other.source, route };
      }
    }
    let actual: ActivityRow = canonical;
    let localRoute: string | null = null;
    let route: EncodedRoute | null = kept?.route ?? null;
    let timing: 'recorded' | 'unavailable' = 'recorded';
    if (route && kept) {
      const source = await db.prepare('SELECT * FROM external_activities WHERE id=?1 AND user_id=?2')
        .bind(kept.activity_id, userId).first<ActivityRow>();
      const stored = await db.prepare('SELECT route FROM activity_routes WHERE activity_id=?1 AND user_id=?2')
        .bind(kept.activity_id, userId).first<{ route: string }>();
      if (!source || !stored || !allowedSource(source.source)
        || (source.id !== canonical.id && source.duplicate_of !== canonical.id)
        || (source.deleted_at !== null && source.duplicate_of !== canonical.id)) return null;
      // The facade's earlier read can race a route upload. Bind geometry and
      // evidence to the same current bytes that the write later checks.
      try { route = asEncodedRoute(JSON.parse(stored.route)); } catch { return null; }
      if (!route) return null;
      actual = source; localRoute = stored.route;
      const points = decodeRoute(route).flat();
      if (points.length < 2 || points.some((p, i) => !Number.isFinite(p.t) || (i > 0 && p.t <= points[i - 1]!.t))) timing = 'unavailable';
    } else if (canonical.source === 'intervals') {
      const provider = await deps.getIntervalsActivityRoute(db, env, userId, activityId);
      if (!provider.ok) {
        if (provider.reason === 'unavailable') throw new RouteRecordError(503, 'Activity route is temporarily unavailable');
        return null;
      }
      route = provider.route; timing = provider.timing;
    }
    if (!route) return null;
    const evidence_hash = await hash(JSON.stringify([canonical.id, revision(canonical), actual.id, revision(actual), route, timing]));
    return { activity_id: canonical.id, sport: canonical.kind as Sport, source: actual.source, route, timing,
      evidence_hash, canonical, actual, localRoute };
  }
  async function getRouteRecordEvidence(db: D1Database, env: Env, userId: string, activityId: string): Promise<RouteRecordEvidence> {
    const e = await evidence(db, env, userId, activityId);
    if (!e) throw new RouteRecordError(404, 'No eligible route is available for this activity');
    const { canonical: _c, actual: _a, localRoute: _r, ...publicEvidence } = e;
    return publicEvidence;
  }
  async function createRouteRecord(db: D1Database, env: Env, userId: string,
    input: RouteCourseSelection & { id: string; name: string; activity_id: string; evidence_hash: string }, actor = 'web') {
    const receipt = JSON.stringify({ name: input.name.trim(), activity_id: input.activity_id, evidence_hash: input.evidence_hash,
      kind: input.kind, track_index: input.track_index, start_m: input.start_m, end_m: input.end_m ?? null, reverse: input.reverse ?? false });
    const existing = await db.prepare('SELECT * FROM route_record_courses WHERE id=?1').bind(input.id).first<CourseRow>();
    if (existing) {
      if (existing.owner_id !== userId || existing.deleted_at !== null || existing.creation_receipt !== receipt)
        throw new RouteRecordError(409, 'This creation ID has already been used');
      await courseFor(db, userId, input.id);
      return { course: serializeCourse(existing, userId) };
    }
    const e = await evidence(db, env, userId, input.activity_id);
    if (!e || e.evidence_hash !== input.evidence_hash) throw new RouteRecordError(409, 'The activity route changed; choose the segment again');
    let geometry;
    try { geometry = buildRouteCourse(e.route, input); }
    catch (error) { throw new RouteRecordError(400, error instanceof Error ? error.message : 'Invalid segment'); }
    const at = Date.now();
    const result = await db.batch([
      db.prepare(`INSERT INTO route_record_courses (id,owner_id,name,sport,kind,geometry,distance_m,creation_receipt,created_at)
        SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9 WHERE ${alive('?2')}
        AND EXISTS (SELECT 1 FROM external_activities WHERE id=?10 AND user_id=?2 AND deleted_at IS NULL
          AND duplicate_of IS NULL AND synced_at=?11 AND raw IS ?12)
        AND (?13 IS NULL OR EXISTS (SELECT 1 FROM activity_routes WHERE activity_id=?14 AND user_id=?2 AND route=?13))
        AND EXISTS (SELECT 1 FROM external_activities WHERE id=?14 AND user_id=?2 AND synced_at=?15 AND raw IS ?16
          AND (id=?10 OR duplicate_of=?10) AND (deleted_at IS NULL OR duplicate_of=?10))
        ON CONFLICT(id) DO NOTHING`).bind(input.id, userId, input.name.trim(), e.sport, geometry.kind,
        JSON.stringify(geometry.points), geometry.distance_m, receipt, at, e.canonical.id, e.canonical.synced_at,
        e.canonical.raw, e.localRoute, e.actual.id, e.actual.synced_at, e.actual.raw),
      audit(db, userId, actor, 'create_route_record', input.id),
    ]);
    if (!result[0]!.meta.changes) {
      const concurrent = await db.prepare('SELECT * FROM route_record_courses WHERE id=?1').bind(input.id).first<CourseRow>();
      if (!concurrent || concurrent.owner_id !== userId || concurrent.deleted_at !== null || concurrent.creation_receipt !== receipt)
        throw new RouteRecordError(409, 'Activity or account changed; try again');
    }
    return { course: serializeCourse(await courseFor(db, userId, input.id), userId) };
  }

  // Validate the current canonical winner and the actual evidence independently.
  // A source change, route removal or dedup change withdraws old attempts at read
  // time, even when no refresh has run since that mutation.
  async function validAttempts(db: D1Database, courseId: string, userId: string,
    options: { bestOnly?: boolean; since?: number; allowHealth?: boolean; attemptId?: string } = {}): Promise<AttemptRow[]> {
    const rows = (await db.prepare(`SELECT t.*
      FROM route_record_attempts t
      JOIN external_activities a ON a.id=t.activity_id AND a.user_id=t.user_id
      JOIN external_activities s ON s.id=t.source_activity_id AND s.user_id=t.user_id
      LEFT JOIN activity_routes r ON r.activity_id=s.id AND r.user_id=s.user_id
      WHERE t.course_id=?1 AND t.user_id=?2 AND a.deleted_at IS NULL AND a.duplicate_of IS NULL
        AND (s.id=a.id OR s.duplicate_of=a.id)
        AND (s.deleted_at IS NULL OR s.duplicate_of=a.id)
        AND t.canonical_revision=json_array(a.source,a.external_id,a.date,a.kind,a.raw,a.start_date_utc_ms,a.start_date_local_ms,a.deleted_at,a.duplicate_of)
        AND t.source_revision=json_array(s.source,s.external_id,s.date,s.kind,s.raw,s.start_date_utc_ms,s.start_date_local_ms,s.deleted_at,s.duplicate_of)
        AND t.matcher_version=?3
        AND a.source IN ('intervals','recording','healthkit','health_connect','fit')
        AND s.source IN ('intervals','recording','healthkit','health_connect','fit')
        AND (t.local_route_hash IS NULL OR r.route IS NOT NULL)
        AND (?4=0 OR t.excluded=0) AND t.start_ms>=?5
        AND (?6=1 OR (s.source NOT IN ('healthkit','health_connect') AND a.source NOT IN ('healthkit','health_connect')))
        AND (?8 IS NULL OR t.id=?8)
      ORDER BY t.elapsed_ms,t.start_ms,t.id LIMIT ?7`).bind(courseId, userId, ROUTE_MATCHER_VERSION,
        options.bestOnly ? 1 : 0, options.since ?? 0, options.allowHealth === false ? 0 : 1, options.bestOnly || options.attemptId ? 1 : 101, options.attemptId ?? null).all<AttemptRow & Record<string, unknown>>()).results;
    const result: AttemptRow[] = [];
    const routeHashes = new Map<string, string>();
    for (const row of rows) {
      if (row.local_route_hash !== null) {
        let currentHash = routeHashes.get(row.source_activity_id);
        if (!currentHash) {
          const current = await db.prepare('SELECT route FROM activity_routes WHERE activity_id=?1 AND user_id=?2')
            .bind(row.source_activity_id, userId).first<{ route: string }>();
          if (!current) continue;
          currentHash = await hash(current.route); routeHashes.set(row.source_activity_id, currentHash);
        }
        if (currentHash !== row.local_route_hash) continue;
      }
      result.push(row);
    }
    return result;
  }
  async function checkedAt(db: D1Database, userId: string, courseId: string): Promise<number | null> {
    return (await db.prepare('SELECT checked_at FROM route_record_checks WHERE course_id=?1 AND user_id=?2')
      .bind(courseId, userId).first<{ checked_at: number | null }>())?.checked_at ?? null;
  }
  async function publications(db: D1Database, userId: string, c: CourseRow) {
    const rows = (await db.prepare(`SELECT p.group_id,g.name AS group_name,x.include_history
      FROM route_record_groups p JOIN groups g ON g.id=p.group_id
      JOIN group_members viewer ON viewer.group_id=p.group_id AND viewer.user_id=?2
      LEFT JOIN route_record_participation x ON x.course_id=p.course_id AND x.group_id=p.group_id AND x.user_id=?2
      WHERE p.course_id=?1 ORDER BY g.name,p.group_id`).bind(c.id, userId)
      .all<{ group_id: string; group_name: string; include_history: number | null }>()).results;
    const visible = [];
    for (const row of rows) {
      if (c.owner_id !== userId && !(await deps.visibleGroupMembers(db, row.group_id, userId)).some(m => m.user_id === c.owner_id)) continue;
      visible.push({ group_id: row.group_id, group_name: row.group_name,
        participation: row.include_history === null ? null : { enabled: true, include_history: row.include_history === 1 } });
    }
    return visible;
  }
  async function getRouteRecord(db: D1Database, userId: string, courseId: string) {
    const c = await courseFor(db, userId, courseId);
    const attempts = (await validAttempts(db, courseId, userId)).map(serializeAttempt);
    const best = (await validAttempts(db, courseId, userId, { bestOnly: true }))[0];
    return { course: serializeCourse(c, userId), attempts: attempts.slice(0, 100), attempts_truncated: attempts.length > 100,
      best: best ? serializeAttempt(best) : null,
      checked_at: await checkedAt(db, userId, courseId), coverage: 'available_history' as const,
      publications: await publications(db, userId, c) };
  }
  async function listRouteRecords(db: D1Database, userId: string, cursor?: string) {
    const after = parseCursor(cursor, 'list', userId);
    const rows = (await db.prepare(`SELECT c.* FROM route_record_courses c WHERE ${ACCESS} AND c.id>?1 ORDER BY c.id LIMIT 51`)
      .bind(after, userId).all<CourseRow>()).results;
    const courses = [];
    for (const c of rows.slice(0, 50)) {
      const attempts = await validAttempts(db, c.id, userId, { bestOnly: true });
      courses.push({ ...serializeCourse(c, userId), best: attempts.find(a => !a.excluded) ? serializeAttempt(attempts.find(a => !a.excluded)!) : null,
        checked_at: await checkedAt(db, userId, c.id) });
    }
    return { courses, next_cursor: rows.length > 50 ? cursorFor('list', userId, rows[49]!.id) : null };
  }
  async function deleteRouteRecord(db: D1Database, userId: string, courseId: string, actor = 'web') {
    const c = await courseFor(db, userId, courseId);
    if (c.owner_id !== userId) throw new RouteRecordError(404, 'Route record not found');
    const result = await db.batch([
      db.prepare(`UPDATE route_record_courses SET deleted_at=?3 WHERE id=?1 AND owner_id=?2 AND ${alive('?2')}`)
        .bind(courseId, userId, Date.now()),
      audit(db, userId, actor, 'delete_route_record', courseId),
      db.prepare(`DELETE FROM route_record_groups WHERE course_id=?1
        AND EXISTS (SELECT 1 FROM route_record_courses WHERE id=?1 AND owner_id=?2 AND deleted_at IS NOT NULL)`).bind(courseId, userId),
    ]);
    if (!result[0]!.meta.changes) throw new RouteRecordError(404, 'Route record not found');
    return { deleted: true };
  }
  async function refreshRouteRecord(db: D1Database, env: Env, userId: string, courseId: string, cursor?: string, actor = 'web') {
    const c = await courseFor(db, userId, courseId);
    let after = parseCursor(cursor, courseId, userId);
    const rows = (await db.prepare(`SELECT * FROM external_activities
      WHERE user_id=?1 AND kind=?2 AND deleted_at IS NULL AND duplicate_of IS NULL AND id>?3
      ORDER BY id LIMIT 4`).bind(userId, c.sport, after).all<ActivityRow>()).results;
    let processed = 0, matched = 0, unavailable = 0, ineligible = 0;
    let transient = false;
    for (const a of rows.slice(0, 3)) {
      let e: Evidence | null = null;
      if (!allowedSource(a.source)) ineligible++;
      else {
        try { e = await evidence(db, env, userId, a.id); }
        catch (error) {
          if (!(error instanceof RouteRecordError) || error.status !== 503) throw error;
          unavailable++; transient = true; break;
        }
        if (!e || e.timing !== 'recorded') unavailable++;
      }
      const matches = e?.timing === 'recorded'
        ? matchRouteCourse({ kind: c.kind, points: JSON.parse(c.geometry), distance_m: c.distance_m }, e.route) : [];
      const observed = e?.canonical ?? a;
      const guard = `${accessible} AND EXISTS (SELECT 1 FROM external_activities WHERE id=?3 AND user_id=?2
        AND deleted_at IS NULL AND duplicate_of IS NULL AND synced_at=?4 AND raw IS ?5)`;
      const base = [courseId, userId, observed.id, observed.synced_at, observed.raw] as const;
      const matchRows = JSON.stringify(matches.map(m => ({ ...m, id: crypto.randomUUID() })));
      const statements = [db.prepare(`DELETE FROM route_record_attempts
        WHERE course_id=?1 AND user_id=?2 AND activity_id=?3 AND ${guard}
          AND ordinal NOT IN (SELECT json_extract(value,'$.ordinal') FROM json_each(?6))`).bind(...base, matchRows)];
      if (e && matches.length > 0) {
        const localHash = e.localRoute === null ? null : await hash(e.localRoute);
        // One statement regardless of lap count: real long recordings must
        // not exhaust the Worker's per-request D1 query limit.
        statements.push(db.prepare(`INSERT INTO route_record_attempts
          (id,course_id,user_id,activity_id,source_activity_id,source,canonical_revision,source_revision,
           evidence_hash,local_route_hash,matcher_version,ordinal,date,start_ms,end_ms,elapsed_ms,excluded,checked_at)
          SELECT json_extract(m.value,'$.id'),?1,?2,?3,?7,?8,?9,?10,?11,?12,?13,
            json_extract(m.value,'$.ordinal'),?14,json_extract(m.value,'$.start_ms'),
            json_extract(m.value,'$.end_ms'),json_extract(m.value,'$.elapsed_ms'),0,?15
          FROM json_each(?6) m WHERE ${guard}
            AND EXISTS (SELECT 1 FROM external_activities WHERE id=?7 AND user_id=?2 AND synced_at=?16 AND raw IS ?17
              AND (id=?3 OR duplicate_of=?3) AND (deleted_at IS NULL OR duplicate_of=?3))
            AND (?18 IS NULL OR EXISTS (SELECT 1 FROM activity_routes WHERE activity_id=?7 AND user_id=?2 AND route=?18))
          ON CONFLICT(course_id,user_id,activity_id,ordinal) DO UPDATE SET
            source_activity_id=excluded.source_activity_id,source=excluded.source,
            canonical_revision=excluded.canonical_revision,source_revision=excluded.source_revision,
            excluded=CASE WHEN route_record_attempts.evidence_hash=excluded.evidence_hash
              THEN route_record_attempts.excluded ELSE 0 END,
            exclusion_version=CASE WHEN route_record_attempts.evidence_hash=excluded.evidence_hash
              THEN route_record_attempts.exclusion_version ELSE route_record_attempts.exclusion_version+1 END,
            evidence_hash=excluded.evidence_hash,local_route_hash=excluded.local_route_hash,
            matcher_version=excluded.matcher_version,date=excluded.date,start_ms=excluded.start_ms,
            end_ms=excluded.end_ms,elapsed_ms=excluded.elapsed_ms,checked_at=excluded.checked_at`)
          .bind(...base, matchRows, e.actual.id, e.actual.source, revision(e.canonical), revision(e.actual),
            e.evidence_hash, localHash, ROUTE_MATCHER_VERSION, e.canonical.date, Date.now(),
            e.actual.synced_at, e.actual.raw, e.localRoute));
      }
      statements.push(audit(db, userId, actor, 'refresh_route_record', courseId));
      const evidenceGuard = e ? ` AND EXISTS (SELECT 1 FROM external_activities WHERE id=?6 AND user_id=?2
        AND synced_at=?7 AND raw IS ?8 AND (id=?3 OR duplicate_of=?3) AND (deleted_at IS NULL OR duplicate_of=?3))
        AND (?9 IS NULL OR EXISTS (SELECT 1 FROM activity_routes WHERE activity_id=?6 AND user_id=?2 AND route=?9))` : '';
      // A SELECT in the same transaction is an explicit receipt even when a
      // valid no-match delete changes zero rows. Never claim checked history
      // after a source update defeated the write's evidence predicates.
      statements.push(e
        ? db.prepare(`SELECT 1 AS current WHERE ${guard}${evidenceGuard}`)
          .bind(...base, e.actual.id, e.actual.synced_at, e.actual.raw, e.localRoute)
        : db.prepare(`SELECT 1 AS current WHERE ${guard}`).bind(...base));
      const committed = await db.batch(statements);
      if (!committed[committed.length - 1]?.results.length) { unavailable++; transient = true; break; }
      // Recheck authorization after the transactional mutation so a concurrent
      // departure is not acknowledged as a successful scan.
      await courseFor(db, userId, courseId);
      processed++; matched += matches.length; after = a.id;
    }
    const complete = !transient && rows.length <= 3;
    if (complete) await db.batch([
      db.prepare(`INSERT INTO route_record_checks(course_id,user_id,checked_at)
        SELECT ?1,?2,?3 WHERE ${accessible}
        ON CONFLICT(course_id,user_id) DO UPDATE SET checked_at=excluded.checked_at`).bind(courseId, userId, Date.now()),
      audit(db, userId, actor, 'check_route_record_history', courseId),
    ]);
    return { processed, matched, unavailable, ineligible,
      next_cursor: complete ? null : cursorFor(courseId, userId, after), complete,
      checked_at: await checkedAt(db, userId, courseId) };
  }
  async function setRouteRecordGroup(db: D1Database, userId: string, courseId: string, groupId: string, shared: boolean, actor = 'web') {
    const c = await courseFor(db, userId, courseId);
    if (c.owner_id !== userId) throw new RouteRecordError(404, 'Route record not found');
    const member = await db.prepare('SELECT 1 FROM group_members WHERE group_id=?1 AND user_id=?2').bind(groupId, userId).first();
    if (!member) throw new RouteRecordError(404, 'Group not found');
    const statement = shared
      ? db.prepare(`INSERT INTO route_record_groups(course_id,group_id,shared_by,created_at)
          SELECT ?1,?3,?2,?4 WHERE ${owns}
            AND EXISTS (SELECT 1 FROM group_members WHERE group_id=?3 AND user_id=?2)
          ON CONFLICT(course_id,group_id) DO NOTHING`).bind(courseId, userId, groupId, Date.now())
      : db.prepare(`DELETE FROM route_record_groups WHERE course_id=?1 AND group_id=?3 AND ${owns}`)
        .bind(courseId, userId, groupId);
    await db.batch([statement, audit(db, userId, actor, shared ? 'share_route_record' : 'unshare_route_record', courseId)]);
    await courseFor(db, userId, courseId);
    const membership = await db.prepare('SELECT 1 FROM group_members WHERE group_id=?1 AND user_id=?2').bind(groupId, userId).first();
    const saved = await db.prepare('SELECT 1 FROM route_record_groups WHERE course_id=?1 AND group_id=?2').bind(courseId, groupId).first();
    if (!membership || Boolean(saved) !== shared) throw new RouteRecordError(409, 'Group membership changed; refresh and try again');
    return { shared };
  }
  async function requirePublication(db: D1Database, userId: string, courseId: string, groupId: string) {
    const c = await courseFor(db, userId, courseId);
    const p = await db.prepare(`SELECT 1 FROM route_record_groups p
      JOIN group_members gm ON gm.group_id=p.group_id AND gm.user_id=?2
      WHERE p.course_id=?1 AND p.group_id=?3`).bind(courseId, userId, groupId).first();
    const members = await deps.visibleGroupMembers(db, groupId, userId);
    if (!p || !members.some(m => m.user_id === c.owner_id)) throw new RouteRecordError(404, 'Shared route record not found');
    return { course: c, members };
  }
  async function setRouteRecordParticipation(db: D1Database, userId: string, courseId: string, groupId: string,
    enabled: boolean, includeHistory: boolean, actor = 'web') {
    await requirePublication(db, userId, courseId, groupId);
    const publicationGuard = `${accessible} AND EXISTS (SELECT 1 FROM route_record_groups p
      JOIN route_record_courses c ON c.id=p.course_id
      JOIN group_members author ON author.group_id=p.group_id AND author.user_id=c.owner_id
      WHERE p.course_id=?1 AND p.group_id=?3 AND (c.owner_id=?2 OR (
        NOT EXISTS (SELECT 1 FROM group_sharing_restrictions r WHERE r.user_id=c.owner_id AND r.active=1)
        AND NOT EXISTS (SELECT 1 FROM group_member_blocks b WHERE b.active=1 AND
          ((b.blocker_id=?2 AND b.blocked_id=c.owner_id) OR (b.blocker_id=c.owner_id AND b.blocked_id=?2))))))
      AND EXISTS (SELECT 1 FROM group_members WHERE group_id=?3 AND user_id=?2)`;
    const statement = enabled
      ? db.prepare(`INSERT INTO route_record_participation(course_id,group_id,user_id,include_history,consented_at)
          SELECT ?1,?3,?2,?4,?5 WHERE ${publicationGuard}
          ON CONFLICT(course_id,group_id,user_id) DO UPDATE SET include_history=excluded.include_history,
            consented_at=CASE WHEN route_record_participation.include_history=excluded.include_history
              THEN route_record_participation.consented_at ELSE excluded.consented_at END`)
        .bind(courseId, userId, groupId, includeHistory ? 1 : 0, Date.now())
      : db.prepare(`DELETE FROM route_record_participation WHERE course_id=?1 AND group_id=?3 AND user_id=?2
          AND ${alive('?2')}`).bind(courseId, userId, groupId);
    await db.batch([statement, audit(db, userId, actor, enabled ? 'join_route_record' : 'leave_route_record', courseId)]);
    await requirePublication(db, userId, courseId, groupId);
    const saved = await db.prepare('SELECT include_history FROM route_record_participation WHERE course_id=?1 AND group_id=?2 AND user_id=?3')
      .bind(courseId, groupId, userId).first<{ include_history: number }>();
    if (Boolean(saved) !== enabled || (saved && saved.include_history !== (includeHistory ? 1 : 0)))
      throw new RouteRecordError(409, 'Group participation changed; refresh and try again');
    return { enabled, include_history: includeHistory };
  }
  async function getRouteRecordLeaderboard(db: D1Database, userId: string, courseId: string, groupId: string) {
    const { members } = await requirePublication(db, userId, courseId, groupId);
    const participants = (await db.prepare(`SELECT p.user_id,p.include_history,p.consented_at,u.share_health_activities
      FROM route_record_participation p JOIN users u ON u.id=p.user_id
      WHERE p.course_id=?1 AND p.group_id=?2 AND ${alive('p.user_id')}`)
      .bind(courseId, groupId).all<{ user_id: string; include_history: number; consented_at: number; share_health_activities: number }>()).results;
    const entries: { rank: number; user_id: string; display_name: string; elapsed_ms: number; date: string }[] = [];
    for (const p of participants) {
      const member = members.find(m => m.user_id === p.user_id);
      if (!member) continue;
      const best = (await validAttempts(db, courseId, p.user_id, { bestOnly: true,
        since: p.include_history === 1 ? 0 : p.consented_at, allowHealth: p.share_health_activities === 1 }))[0];
      if (best) entries.push({ rank: 0, user_id: p.user_id, display_name: member.display_name, elapsed_ms: best.elapsed_ms, date: best.date });
    }
    entries.sort((a, b) => a.elapsed_ms - b.elapsed_ms || a.user_id.localeCompare(b.user_id));
    entries.forEach((entry, i) => { entry.rank = i > 0 && entry.elapsed_ms === entries[i - 1]!.elapsed_ms ? entries[i - 1]!.rank : i + 1; });
    return { entries, checked_at: await checkedAt(db, userId, courseId), coverage: 'available_history' as const };
  }
  async function setRouteRecordAttemptExcluded(db: D1Database, userId: string, courseId: string, attemptId: string,
    excluded: boolean, expectedEvidenceHash: string, expectedExclusionVersion: number, actor = 'web') {
    if (!Number.isSafeInteger(expectedExclusionVersion) || expectedExclusionVersion < 0 || expectedExclusionVersion >= Number.MAX_SAFE_INTEGER)
      throw new RouteRecordError(400, 'A current exclusion version is required');
    await courseFor(db, userId, courseId);
    const attempt = (await validAttempts(db, courseId, userId, { attemptId }))[0];
    if (!attempt) throw new RouteRecordError(404, 'Attempt not found');
    if (attempt.evidence_hash !== expectedEvidenceHash)
      throw new RouteRecordError(409, 'Attempt evidence changed; refresh and try again', serializeAttempt(attempt));
    const result = await db.batch([
      // Even a desired-state no-op advances the version: an early Undo must
      // fence an older exclusion whose request has not reached this batch yet.
      db.prepare(`UPDATE route_record_attempts SET excluded=?5,exclusion_version=exclusion_version+1
        WHERE course_id=?1 AND user_id=?2 AND id=?3 AND evidence_hash=?4 AND exclusion_version=?6 AND ${accessible}`)
        .bind(courseId, userId, attemptId, expectedEvidenceHash, excluded ? 1 : 0, expectedExclusionVersion),
      audit(db, userId, actor, excluded ? 'exclude_route_record_attempt' : 'include_route_record_attempt', courseId),
    ]);
    if (result[0]!.meta.changes) return { excluded, exclusion_version: expectedExclusionVersion + 1 };
    await courseFor(db, userId, courseId);
    const current = (await validAttempts(db, courseId, userId, { attemptId }))[0];
    if (!current) throw new RouteRecordError(404, 'Attempt not found');
    // A lost response may retry the one committed successor, never a later
    // matching state reached through Undo or replacement source evidence.
    if (current.evidence_hash === expectedEvidenceHash && current.exclusion_version === expectedExclusionVersion + 1
      && (current.excluded === 1) === excluded) return { excluded, exclusion_version: current.exclusion_version };
    throw new RouteRecordError(409, 'Attempt changed; review the current result and try again', serializeAttempt(current));
  }
  return { getRouteRecordEvidence, createRouteRecord, getRouteRecord, listRouteRecords, deleteRouteRecord,
    refreshRouteRecord, setRouteRecordGroup, setRouteRecordParticipation, getRouteRecordLeaderboard, setRouteRecordAttemptExcluded };
}
