import { env, applyD1Migrations, fetchMock, SELF } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { issueAppJwt } from '../src/auth';
import { encodeRoute } from '../src/activityRoute';
import { deleteUserAccount, exportUserData, getActivityRoute } from '../src/db';
import { createRouteRecordService } from '../src/services/routeRecords';

const BASE = 'https://tres-fort.test';
const START = Date.parse('2026-11-01T15:00:00Z');
type Member = { id: string; jwt: string };
beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
beforeEach(() => { fetchMock.activate(); fetchMock.disableNetConnect(); });
afterEach(() => { fetchMock.deactivate(); fetchMock.enableNetConnect(); });
async function owner(): Promise<Member> {
  const response = await SELF.fetch(`${BASE}/auth/dev`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: 'test-dev' }) });
  const { jwt } = await response.json<{ jwt: string }>();
  const row = await env.DB.prepare('SELECT id FROM users ORDER BY created_at LIMIT 1').first<{ id: string }>();
  return { id: row!.id, jwt };
}
async function member(): Promise<Member> {
  await owner();
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO users(id,apple_sub,display_name,created_at) VALUES(?1,?1,?2,?3)').bind(id, 'Runner', Date.now()).run();
  return { id, jwt: await issueAppJwt(id, 'test-secret') };
}
async function request(user: Member, path: string, method = 'GET', body?: unknown) {
  const response = await SELF.fetch(`${BASE}/api${path}`, { method,
    headers: { Authorization: `Bearer ${user.jwt}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json<any>() };
}
function route(stepMs = 3000, shift = 0) {
  return encodeRoute([Array.from({ length: 31 }, (_, i) => ({ t: START + shift + i * stepMs,
    lat: 37.77 + i * 0.00009, lon: -122.47, alt: null }))])!;
}
async function activity(user: Member, source = 'recording', stepMs = 3000, opts: { id?: string; noRoute?: boolean; shift?: number } = {}) {
  const id = opts.id ?? `activity:${crypto.randomUUID()}`;
  await env.DB.prepare(`INSERT INTO external_activities(id,user_id,source,external_id,date,kind,name,raw,synced_at,start_date_utc_ms,start_date_local_ms)
    VALUES(?1,?2,?3,?1,'2026-11-01','run','Run','{}',?4,?5,?5)`).bind(id, user.id, source, Date.now(), START).run();
  if (!opts.noRoute) await env.DB.prepare(`INSERT INTO activity_routes(activity_id,user_id,point_count,route,created_at) VALUES(?1,?2,31,?3,?4)`)
    .bind(id, user.id, JSON.stringify(route(stepMs, opts.shift)), Date.now()).run();
  return id;
}
async function create(user: Member, activityId?: string) {
  const activity_id = activityId ?? await activity(user);
  const evidence = await request(user, `/activities/${encodeURIComponent(activity_id)}/route-record-evidence`);
  expect(evidence.status, JSON.stringify(evidence.body)).toBe(200);
  const input = { id: crypto.randomUUID(), name: 'Lakeside section', activity_id, evidence_hash: evidence.body.evidence_hash,
    kind: 'section', track_index: 0, start_m: 30, end_m: 180 };
  const result = await request(user, '/route-records', 'POST', input);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return { id: input.id, activity_id, input, course: result.body.course };
}
async function refresh(user: Member, id: string) {
  const result = await request(user, `/route-records/${id}/refresh`, 'POST', {});
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body;
}
async function group(users: Member[]) {
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO groups(id,name,created_by,created_at) VALUES(?1,?2,?3,?4)').bind(id, 'Friends', users[0]!.id, Date.now()).run();
  for (const user of users) await env.DB.prepare('INSERT INTO group_members(group_id,user_id,joined_at) VALUES(?1,?2,?3)').bind(id, user.id, Date.now()).run();
  return id;
}
async function participate(user: Member, course: string, groupId: string, enabled = true, include_history = true) {
  return request(user, `/route-records/${course}/groups/${groupId}/participation`, 'PUT', { enabled, include_history });
}
async function leaderboard(user: Member, course: string, groupId: string) {
  return request(user, `/route-records/${course}/leaderboard?group_id=${groupId}`);
}

describe('route records', () => {
  it('creates immutable personal geometry, records elapsed attempts and retries without duplicate audit', async () => {
    const user = await member();
    const made = await create(user);
    expect(made.course).toMatchObject({ owner_id: user.id, sport: 'run', kind: 'section', is_owner: true });
    expect(made.course.points[0]).not.toHaveProperty('t');
    expect((await request(user, '/route-records', 'POST', made.input)).status).toBe(200);
    expect((await request(user, '/route-records', 'POST', { ...made.input, name: 'Different' })).status).toBe(409);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE tool='create_route_record'").first<{ n: number }>())!.n).toBe(1);
    const checked = await refresh(user, made.id);
    expect(checked).toMatchObject({ processed: 1, matched: 1, complete: true, next_cursor: null });
    const detail = await request(user, `/route-records/${made.id}`);
    expect(detail.body.best.elapsed_ms).toBeGreaterThan(44000);
    expect(detail.body.best.elapsed_ms).toBeLessThan(46000);
    expect(detail.body).toMatchObject({ coverage: 'available_history', publications: [], attempts_truncated: false });
    expect(detail.body.checked_at).toBeTypeOf('number');
    expect((await request(user, '/route-records')).body.courses).toHaveLength(1);
    await refresh(user, made.id);
    expect((await request(user, `/route-records/${made.id}`)).body.attempts).toHaveLength(1);
  });

  it('isolates evidence, courses and attempts, rejects stale evidence and cannot resurrect deleted IDs', async () => {
    const a = await member(), b = await member();
    const made = await create(a);
    expect((await request(b, `/activities/${encodeURIComponent(made.activity_id)}/route-record-evidence`)).status).toBe(404);
    expect((await request(b, `/route-records/${made.id}`)).status).toBe(404);
    expect((await request(b, `/route-records/${made.id}/refresh`, 'POST', {})).status).toBe(404);
    expect((await request(b, `/route-records/${made.id}`, 'DELETE')).status).toBe(404);
    await env.DB.prepare('UPDATE activity_routes SET route=?2 WHERE activity_id=?1').bind(made.activity_id, JSON.stringify(route(4000))).run();
    expect((await request(a, '/route-records', 'POST', { ...made.input, id: crypto.randomUUID() })).status).toBe(409);
    expect((await request(a, `/route-records/${made.id}`, 'DELETE')).status).toBe(200);
    expect((await request(a, '/route-records', 'POST', made.input)).status).toBe(409);
    expect((await request(a, '/route-records')).body.courses).toEqual([]);
  });

  it('withdraws modified, removed and superseded evidence while preserving authored geometry', async () => {
    const user = await member(); const made = await create(user);
    await refresh(user, made.id);
    await env.DB.prepare('UPDATE activity_routes SET route=?2 WHERE activity_id=?1').bind(made.activity_id, JSON.stringify(route(4000))).run();
    expect((await request(user, `/route-records/${made.id}`)).body.best).toBeNull();
    await refresh(user, made.id);
    expect((await request(user, `/route-records/${made.id}`)).body.best).not.toBeNull();
    await env.DB.prepare('UPDATE external_activities SET synced_at=synced_at+1 WHERE id=?1').bind(made.activity_id).run();
    expect((await request(user, `/route-records/${made.id}`)).body.best).not.toBeNull();
    await env.DB.prepare("UPDATE external_activities SET raw='{\"changed\":true}' WHERE id=?1").bind(made.activity_id).run();
    expect((await request(user, `/route-records/${made.id}`)).body.best).toBeNull();
    await refresh(user, made.id);
    const canonical = await activity(user, 'intervals', 3000, { noRoute: true });
    await env.DB.prepare('UPDATE external_activities SET duplicate_of=?2,deleted_at=?3 WHERE id=?1').bind(made.activity_id, canonical, Date.now()).run();
    expect((await request(user, `/route-records/${made.id}`)).body.best).toBeNull();
    await refresh(user, made.id);
    expect((await request(user, `/route-records/${made.id}`)).body.best.activity_id).toBe(canonical);
    await env.DB.prepare('DELETE FROM activity_routes WHERE activity_id=?1').bind(made.activity_id).run();
    const detail = await request(user, `/route-records/${made.id}`);
    expect(detail.body.best).toBeNull(); expect(detail.body.course.points.length).toBeGreaterThan(1);
  });

  it('preserves explicit exclusion across repeat scans and checks its evidence token', async () => {
    const user = await member(); const made = await create(user); await refresh(user, made.id);
    const attempt = (await request(user, `/route-records/${made.id}`)).body.best;
    expect((await request(user, `/route-records/${made.id}/attempts/${attempt.id}`, 'PUT', { excluded: true, expected_evidence_hash: '0'.repeat(64), expected_exclusion_version: 0 })).status).toBe(409);
    expect((await request(user, `/route-records/${made.id}/attempts/${attempt.id}`, 'PUT', { excluded: true, expected_evidence_hash: attempt.evidence_hash, expected_exclusion_version: attempt.exclusion_version })).status).toBe(200);
    await refresh(user, made.id);
    const detail = (await request(user, `/route-records/${made.id}`)).body;
    expect(detail.best).toBeNull(); expect(detail.attempts[0]).toMatchObject({ id: attempt.id, excluded: true, exclusion_version: 1 });
  });

  it('fences a delayed exclusion when an early no-op Undo has already been acknowledged', async () => {
    const user = await member(); const made = await create(user); await refresh(user, made.id);
    const attempt = (await request(user, `/route-records/${made.id}`)).body.best;
    let entered!: () => void, resume!: () => void;
    const reachedBatch = new Promise<void>(resolve => { entered = resolve; });
    const releaseBatch = new Promise<void>(resolve => { resume = resolve; });
    const delayedDb = new Proxy(env.DB, {
      get(target, key) {
        if (key === 'batch') return async (statements: D1PreparedStatement[]) => {
          entered(); await releaseBatch; return target.batch(statements);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as D1Database;
    const service = createRouteRecordService({ getActivityRoute,
      getIntervalsActivityRoute: async () => ({ ok: false, reason: 'not_found' }), visibleGroupMembers: async () => [],
    });
    const delayed = service.setRouteRecordAttemptExcluded(delayedDb, user.id, made.id, attempt.id,
      true, attempt.evidence_hash, 0).then(value => ({ value }), error => ({ error }));
    await reachedBatch;
    let undo, delayedResult;
    try {
      undo = await request(user, `/route-records/${made.id}/attempts/${attempt.id}`, 'PUT', {
        excluded: false, expected_evidence_hash: attempt.evidence_hash, expected_exclusion_version: 0,
      });
    } finally { resume(); delayedResult = await delayed; }
    expect(undo).toEqual({ status: 200, body: { excluded: false, exclusion_version: 1 } });
    expect(delayedResult).toMatchObject({ error: { status: 409, attempt: { id: attempt.id, excluded: false, exclusion_version: 1 } } });
    expect((await request(user, `/route-records/${made.id}`)).body.best).toMatchObject({ id: attempt.id, excluded: false, exclusion_version: 1 });
    const audit = await env.DB.prepare("SELECT tool FROM audit_log WHERE user_id=?1 AND tool IN ('exclude_route_record_attempt','include_route_record_attempt')")
      .bind(user.id).all<{ tool: string }>();
    expect(audit.results).toEqual([{ tool: 'include_route_record_attempt' }]);
  });

  it('acknowledges only the immediate matching retry and rejects correction ABA tokens', async () => {
    const user = await member(); const made = await create(user); await refresh(user, made.id);
    const attempt = (await request(user, `/route-records/${made.id}`)).body.best;
    const mutate = (excluded: boolean, expected_exclusion_version?: number) =>
      request(user, `/route-records/${made.id}/attempts/${attempt.id}`, 'PUT', {
        excluded, expected_evidence_hash: attempt.evidence_hash, expected_exclusion_version,
      });
    expect((await mutate(true)).status).toBe(400);
    expect((await mutate(true, -1)).status).toBe(400);
    expect((await mutate(true, 0.5)).status).toBe(400);
    expect(await mutate(true, 0)).toEqual({ status: 200, body: { excluded: true, exclusion_version: 1 } });
    expect(await mutate(true, 0)).toEqual({ status: 200, body: { excluded: true, exclusion_version: 1 } });
    expect(await mutate(false, 1)).toEqual({ status: 200, body: { excluded: false, exclusion_version: 2 } });
    expect(await mutate(true, 0)).toMatchObject({ status: 409, body: { attempt: { id: attempt.id, excluded: false, exclusion_version: 2 } } });
    expect(await mutate(true, 2)).toEqual({ status: 200, body: { excluded: true, exclusion_version: 3 } });
    expect(await mutate(true, 0)).toMatchObject({ status: 409, body: { attempt: { id: attempt.id, excluded: true, exclusion_version: 3 } } });
    const audit = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE user_id=?1 AND tool IN ('exclude_route_record_attempt','include_route_record_attempt')")
      .bind(user.id).first<{ n: number }>();
    expect(audit?.n).toBe(3);
  });

  it('preserves exclusion versions on unchanged evidence and advances them through source ABA', async () => {
    const user = await member(); const made = await create(user); await refresh(user, made.id);
    const initial = (await request(user, `/route-records/${made.id}`)).body.best;
    const mutate = (excluded: boolean, expected_exclusion_version: number) =>
      request(user, `/route-records/${made.id}/attempts/${initial.id}`, 'PUT', {
        excluded, expected_evidence_hash: initial.evidence_hash, expected_exclusion_version,
      });
    expect((await mutate(true, 0)).status).toBe(200);
    await refresh(user, made.id);
    expect((await request(user, `/route-records/${made.id}`)).body.attempts[0])
      .toMatchObject({ id: initial.id, excluded: true, exclusion_version: 1, evidence_hash: initial.evidence_hash });
    await env.DB.prepare('UPDATE external_activities SET raw=?2 WHERE id=?1').bind(made.activity_id, '{"edit":true}').run();
    await refresh(user, made.id);
    const changed = (await request(user, `/route-records/${made.id}`)).body.best;
    expect(changed).toMatchObject({ id: initial.id, excluded: false, exclusion_version: 2 });
    expect(changed.evidence_hash).not.toBe(initial.evidence_hash);
    expect(await mutate(true, 1)).toMatchObject({ status: 409, body: { attempt: changed } });
    await env.DB.prepare('UPDATE external_activities SET raw=?2 WHERE id=?1').bind(made.activity_id, '{}').run();
    await refresh(user, made.id);
    const restored = (await request(user, `/route-records/${made.id}`)).body.best;
    expect(restored).toMatchObject({ id: initial.id, excluded: false, exclusion_version: 3, evidence_hash: initial.evidence_hash });
    expect(await mutate(true, 0)).toMatchObject({ status: 409, body: { attempt: restored } });
    await env.DB.prepare('UPDATE activity_routes SET route=?2 WHERE activity_id=?1').bind(made.activity_id, JSON.stringify(route(6000))).run();
    await refresh(user, made.id);
    const rebuilt = (await request(user, `/route-records/${made.id}`)).body.best;
    expect(rebuilt.id).not.toBe(initial.id);
    expect(rebuilt).toMatchObject({ excluded: false, exclusion_version: 0 });
  });

  it('finds and corrects the true best beyond a full page of excluded faster attempts', async () => {
    const user = await member(); const made = await create(user); await refresh(user, made.id);
    await env.DB.prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<101)
      INSERT INTO route_record_attempts(id,course_id,user_id,activity_id,source_activity_id,source,
        canonical_revision,source_revision,evidence_hash,local_route_hash,matcher_version,ordinal,date,
        start_ms,end_ms,elapsed_ms,excluded,checked_at)
      SELECT t.id || ':' || n,t.course_id,t.user_id,t.activity_id,t.source_activity_id,t.source,
        t.canonical_revision,t.source_revision,t.evidence_hash,t.local_route_hash,t.matcher_version,n+1,t.date,
        t.start_ms,t.start_ms+1000+n,1000+n,1,t.checked_at FROM route_record_attempts t,numbers WHERE t.course_id=?1 AND t.ordinal=1`)
      .bind(made.id).run();
    const detail = (await request(user, `/route-records/${made.id}`)).body;
    expect(detail.attempts).toHaveLength(100); expect(detail.attempts_truncated).toBe(true);
    expect(detail.best.elapsed_ms).toBeGreaterThan(44000); expect(detail.best.excluded).toBe(false);
    const best = detail.best;
    expect(detail.attempts.some((a: any) => a.id === best.id)).toBe(false);
    const exclude = (id: string, excluded: boolean, evidence_hash = best.evidence_hash, expected_exclusion_version = best.exclusion_version) =>
      request(user, `/route-records/${made.id}/attempts/${id}`, 'PUT', { excluded, expected_evidence_hash: evidence_hash, expected_exclusion_version });
    expect((await exclude(best.id, true, '0'.repeat(64))).status).toBe(409);
    expect((await exclude(best.id, true)).status).toBe(200);
    expect((await request(user, `/route-records/${made.id}`)).body.best).toBeNull();
    expect((await exclude(best.id, false, best.evidence_hash, best.exclusion_version + 1)).status).toBe(200);
    const restored = (await request(user, `/route-records/${made.id}`)).body;
    expect(restored.best).toMatchObject({ id: best.id, excluded: false, exclusion_version: 2 });
    expect(restored.attempts).toHaveLength(100); expect(restored.attempts_truncated).toBe(true);

    const other = await member(); const otherCourse = await create(other); await refresh(other, otherCourse.id);
    const foreignBest = (await request(other, `/route-records/${otherCourse.id}`)).body.best;
    expect((await exclude(foreignBest.id, true, foreignBest.evidence_hash)).status).toBe(404);
    expect((await request(other, `/route-records/${otherCourse.id}`)).body.best.excluded).toBe(false);

    // Replacing the route withdraws the old attempt even if its ID/hash were
    // displayed before the replacement. An exact lookup must still fail closed.
    await env.DB.prepare('UPDATE activity_routes SET route=?2 WHERE activity_id=?1')
      .bind(made.activity_id, JSON.stringify(route(6000))).run();
    expect((await exclude(best.id, true)).status).toBe(404);
    expect((await request(user, `/route-records/${made.id}`)).body.best).toBeNull();
  });

  it('pages history at three activities and never scans another member', async () => {
    const user = await member(), other = await member();
    const made = await create(user);
    for (let i = 0; i < 3; i++) await activity(user);
    await activity(other);
    const first = await refresh(user, made.id);
    expect(first).toMatchObject({ processed: 3, complete: false, checked_at: null });
    const second = await request(user, `/route-records/${made.id}/refresh`, 'POST', { cursor: first.next_cursor });
    expect(second.body).toMatchObject({ processed: 1, complete: true, next_cursor: null });
    expect((await request(user, `/route-records/${made.id}`)).body.attempts).toHaveLength(4);
    expect((await request(user, `/route-records/${made.id}/refresh`, 'POST', { cursor: 'bad' })).status).toBe(400);
  });

  it('keeps publication separate from consent, respects history choice, blocks and withdrawal', async () => {
    const a = await member(), b = await member(), outsider = await member(); const gid = await group([a, b]);
    const made = await create(a); await activity(b, 'recording', 2500);
    await refresh(a, made.id);
    expect((await request(a, `/route-records/${made.id}/groups/${gid}`, 'PUT', { shared: true })).status).toBe(200);
    expect((await leaderboard(b, made.id, gid)).body.entries).toEqual([]);
    expect((await request(outsider, `/route-records/${made.id}`)).status).toBe(404);
    expect((await participate(b, made.id, gid, true, false)).status).toBe(200);
    await refresh(b, made.id);
    expect((await leaderboard(a, made.id, gid)).body.entries).toEqual([]);
    expect((await participate(b, made.id, gid)).status).toBe(200);
    const board = await leaderboard(a, made.id, gid);
    expect(board.body.entries).toHaveLength(1);
    expect(board.body.entries[0]).toMatchObject({ rank: 1, user_id: b.id, display_name: 'Runner' });
    expect(board.body.entries[0]).not.toHaveProperty('activity_id');
    await env.DB.prepare('INSERT INTO group_member_blocks(blocker_id,blocked_id,created_at,active) VALUES(?1,?2,?3,1)').bind(a.id, b.id, Date.now()).run();
    expect((await leaderboard(a, made.id, gid)).body.entries).toEqual([]);
    expect((await request(b, `/route-records/${made.id}`)).status).toBe(404);
    await env.DB.prepare('UPDATE group_member_blocks SET active=0').run();
    await env.DB.prepare("INSERT INTO group_sharing_restrictions(user_id,active,reason,updated_at) VALUES(?1,1,'other',?2)").bind(b.id, Date.now()).run();
    expect((await leaderboard(a, made.id, gid)).body.entries).toEqual([]);
    await env.DB.prepare('UPDATE group_sharing_restrictions SET active=0').run();
    await participate(b, made.id, gid, false);
    expect((await leaderboard(a, made.id, gid)).body.entries).toEqual([]);
  });

  it('drops consent on leave/rejoin and unpublishes on author departure', async () => {
    const a = await member(), b = await member(); const gid = await group([a, b]); const made = await create(a);
    await request(a, `/route-records/${made.id}/groups/${gid}`, 'PUT', { shared: true });
    await participate(b, made.id, gid);
    await env.DB.prepare('DELETE FROM group_members WHERE group_id=?1 AND user_id=?2').bind(gid, b.id).run();
    await env.DB.prepare('INSERT INTO group_members(group_id,user_id,joined_at) VALUES(?1,?2,?3)').bind(gid, b.id, Date.now()).run();
    expect((await request(b, `/route-records/${made.id}`)).body.publications[0].participation).toBeNull();
    await env.DB.prepare('DELETE FROM group_members WHERE group_id=?1 AND user_id=?2').bind(gid, a.id).run();
    expect((await request(b, `/route-records/${made.id}`)).status).toBe(404);
    expect((await request(a, `/route-records/${made.id}`)).status).toBe(200);
  });

  it('requires Health sharing in addition to route-record consent and excludes restricted providers', async () => {
    const a = await member(), b = await member(); const gid = await group([a, b]); const made = await create(a);
    const health = await activity(b, 'healthkit', 2500);
    const garmin = await activity(b, 'garmin'); const whoop = await activity(b, 'whoop');
    expect((await request(b, `/activities/${encodeURIComponent(garmin)}/route-record-evidence`)).status).toBe(404);
    expect((await request(b, `/activities/${encodeURIComponent(whoop)}/route-record-evidence`)).status).toBe(404);
    await request(a, `/route-records/${made.id}/groups/${gid}`, 'PUT', { shared: true });
    await participate(b, made.id, gid); await refresh(b, made.id);
    expect((await request(b, `/route-records/${made.id}`)).body.best.activity_id).toBe(health);
    expect((await leaderboard(a, made.id, gid)).body.entries).toEqual([]);
    await env.DB.prepare('UPDATE users SET share_health_activities=1 WHERE id=?1').bind(b.id).run();
    expect((await leaderboard(a, made.id, gid)).body.entries).toHaveLength(1);
    await env.DB.prepare('UPDATE users SET share_health_activities=0 WHERE id=?1').bind(b.id).run();
    expect((await leaderboard(a, made.id, gid)).body.entries).toEqual([]);
  });

  it('exports only owned evidence and removes data when an ordinary or owner account is deleted', async () => {
    for (const user of [await member(), await owner()]) {
      const made = await create(user); await refresh(user, made.id);
      const exported = await exportUserData(env.DB, user.id) as any;
      expect(exported.training.route_records.courses).toHaveLength(1);
      expect(exported.training.route_records.attempts).toHaveLength(1);
      const deleted = await deleteUserAccount(env.DB, user.id, undefined, crypto.randomUUID());
      expect(deleted).not.toHaveProperty('error');
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM route_record_courses WHERE owner_id=?1').bind(user.id).first<{ n: number }>())!.n).toBe(0);
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM route_record_attempts WHERE user_id=?1').bind(user.id).first<{ n: number }>())!.n).toBe(0);
    }
  });
});

function providerStreams(times: unknown = Array.from({ length: 31 }, (_, i) => i * 3)) {
  return [
    ...(times === null ? [] : [{ type: 'time', data: times }]),
    { type: 'latlng', data: Array.from({ length: 31 }, (_, i) => 37.77 + i * 0.00009), data2: Array(31).fill(-122.47) },
  ];
}
function providerReply(value: unknown, times = 1, status = 200) {
  fetchMock.get('https://intervals.icu').intercept({ path: () => true, method: 'GET' }).reply(status, value as object).times(times);
}

describe('route record evidence provenance', () => {
  it('can create geometry with no provider clock but never ranks synthesized timestamps', async () => {
    const user = await owner(); const id = await activity(user, 'intervals', 3000, { noRoute: true });
    providerReply(providerStreams(null), 3);
    const e = await request(user, `/activities/${encodeURIComponent(id)}/route-record-evidence`);
    expect(e.status).toBe(200); expect(e.body.timing).toBe('unavailable');
    const input = { id: crypto.randomUUID(), name: 'Untimed map', activity_id: id, evidence_hash: e.body.evidence_hash,
      kind: 'section', track_index: 0, start_m: 30, end_m: 180 };
    expect((await request(user, '/route-records', 'POST', input)).status).toBe(200);
    expect(await refresh(user, input.id)).toMatchObject({ processed: 1, matched: 0, unavailable: 1, complete: true });
    expect((await request(user, `/route-records/${input.id}`)).body.best).toBeNull();
  });

  it('rejects misaligned and non-increasing provider time streams while retaining their map', async () => {
    const user = await owner(); const id = await activity(user, 'intervals', 3000, { noRoute: true });
    for (const time of [[0, 1], Array(31).fill(0), Array.from({ length: 31 }, (_, i) => i === 10 ? null : i * 3)]) {
      providerReply(providerStreams(time));
      const e = await request(user, `/activities/${encodeURIComponent(id)}/route-record-evidence`);
      expect(e.status).toBe(200); expect(e.body.timing).toBe('unavailable');
    }
  });

  it('ranks real provider time and stops rather than skipping a transient provider failure', async () => {
    const user = await owner(); const made = await create(user);
    const id = await activity(user, 'intervals', 3000, { id: 'z-provider', noRoute: true });
    providerReply({}, 1, 503);
    const failed = await refresh(user, made.id);
    expect(failed).toMatchObject({ processed: 1, unavailable: 1, complete: false, checked_at: null });
    expect(failed.next_cursor).toBeTypeOf('string');
    providerReply(providerStreams());
    const resumed = await request(user, `/route-records/${made.id}/refresh`, 'POST', { cursor: failed.next_cursor });
    expect(resumed.body).toMatchObject({ processed: 1, matched: 1, complete: true });
    const detail = (await request(user, `/route-records/${made.id}`)).body;
    expect(detail.attempts.some((a: any) => a.activity_id === id)).toBe(true);
  });

  it('matches the same route bytes it guards when the stored route changes during evidence lookup', async () => {
    const user = await member(); const made = await create(user);
    const service = createRouteRecordService({
      getActivityRoute: async (db, userId, activityId) => {
        const old = await getActivityRoute(db, userId, activityId);
        await db.prepare('UPDATE activity_routes SET route=?2 WHERE activity_id=?1').bind(activityId, JSON.stringify(route(6000))).run();
        return old;
      },
      getIntervalsActivityRoute: async () => ({ ok: false, reason: 'not_found' }), visibleGroupMembers: async () => [],
    });
    const result = await service.refreshRouteRecord(env.DB, env, user.id, made.id);
    expect(result).toMatchObject({ matched: 1, complete: true });
    const best = (await request(user, `/route-records/${made.id}`)).body.best;
    expect(best.elapsed_ms).toBeGreaterThan(89000); expect(best.elapsed_ms).toBeLessThan(91000);
  });

  it('does not acknowledge checked history if a source changes before the write transaction', async () => {
    const user = await owner(); const made = await create(user);
    await activity(user, 'intervals', 3000, { id: 'z-provider', noRoute: true });
    const service = createRouteRecordService({ getActivityRoute,
      getIntervalsActivityRoute: async (db, _env, _user, activityId) => {
        await db.prepare('UPDATE external_activities SET synced_at=synced_at+1 WHERE id=?1').bind(activityId).run();
        return { ok: true, activity_id: activityId, route: route(), timing: 'recorded' };
      }, visibleGroupMembers: async () => [],
    });
    const result = await service.refreshRouteRecord(env.DB, env, user.id, made.id);
    expect(result).toMatchObject({ processed: 1, matched: 1, unavailable: 1, complete: false, checked_at: null });
    expect((await request(user, `/route-records/${made.id}`)).body.attempts).toHaveLength(1);
  });
});
