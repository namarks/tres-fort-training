import { env, applyD1Migrations, fetchMock, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import { issueAppJwt } from '../src/auth';
import { createGroup, diagnosticsActivity, getGroupFeed, getUserIntervalsCreds, resolveIntervalsCredential, syncExternalActivities } from '../src/db';
import { parseManualActivity } from '../src/manualActivity';
import { SPORTS } from '../src/sports';

const base = 'https://tres-fort.test';
const date = '2026-10-27';
const manual = '/activities/manual';
const makeEntry = () => ({ id: crypto.randomUUID(), date, sport: 'run', start_time: '08:04', duration_s: 3600 });
const owner = async () => {
  const response = await SELF.fetch(base + '/auth/dev', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: 'test-dev' }),
  });
  const { jwt } = await response.json<{ jwt: string }>();
  const row = await env.DB.prepare('SELECT id FROM users ORDER BY created_at LIMIT 1').first<{ id: string }>();
  return { jwt, id: row!.id };
};
const unconnected = async () => {
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO users(id,apple_sub,created_at) VALUES (?1,?1,?2)').bind(id, Date.now()).run();
  return { id, jwt: await issueAppJwt(id, 'test-secret') };
};
async function api(jwt: string, path: string, method: string = 'GET', data?: unknown) {
  const res = await SELF.fetch(base + '/api' + path, {
    method, headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
  });
  return { status: res.status, body: await res.json<any>() };
}
async function tool(name: string, args: Record<string, unknown>) {
  const res = await SELF.fetch(base + '/mcp', {
    method: 'POST', headers: { Authorization: 'Bearer test-mcp-token', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  return JSON.parse((await res.json<any>()).result.content[0].text);
}

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
beforeEach(() => { fetchMock.activate(); fetchMock.disableNetConnect(); });
afterEach(() => { fetchMock.deactivate(); fetchMock.enableNetConnect(); });

describe('manual sports', () => {
  it('accepts every sport and rejects bad inputs before writing', async () => {
    const { jwt } = await owner();
    for (const { id } of SPORTS) expect(parseManualActivity({ ...makeEntry(), sport: id }).input?.sport).toBe(id);
    for (const invalid of [
      { date: '2026-02-30' }, { start_time: '24:01' }, { id: 'bad' }, { user_id: crypto.randomUUID() },
      { duration_s: 0 }, { duration_s: 4.5 }, { duration_s: 86401 }, { effort: 0 }, { effort: 11 },
      { avg_hr: 251 }, { title: 'x'.repeat(201) }, { sport: 'unknown' }, { sport: 'yoga', distance_m: 1 },
      { sport: 'soccer', copy_to_intervals: true }, { copy_to_intervals: 'yes' }, { distance_m: -1 },
      { copy_to_intervals: true }, { copy_generation: 1 }, { copy_to_intervals: true, copy_generation: -1 },
      { copy_to_intervals: true, copy_generation: 1.5 }, { copy_to_intervals: true, copy_generation: '1' },
      { swim_location: 'pool' }, { sport: 'swim', swim_location: 'open_water', lengths: 4 },
      { sport: 'swim', swim_location: 'pool', pool_length_m: 25, pool_unit: 'm', lengths: 2, distance_m: 100 },
      { sport: 'swim', swim_location: 'pool', pool_length_m: 25, pool_unit: 'm', lengths: 2001 },
    ]) {
      expect(await api(jwt, manual, 'POST', { ...makeEntry(), ...invalid })).toMatchObject({
        status: 400, body: { error: 'invalid_fields' },
      });
    }
    expect((await api('bad', manual, 'POST', makeEntry())).status).toBe(401);
    expect((await api(jwt, '/state')).body.external_activities).toEqual([]);
  });

  it('stores distance, effort load and notes without a connection, keeps retries immutable, and scopes deletion', async () => {
    const other = await owner();
    const { jwt, id } = await unconnected();
    const v = { ...makeEntry(), notes: 'private note', distance_m: 8300.5, effort: 7, copy_to_intervals: true, copy_generation: 1 };
    const fullId = 'manual:' + id + ':' + v.id;
    expect(await api(jwt, manual, 'POST', v)).toMatchObject({ status: 201, body: { ok: true,
      activity_id: fullId, destination: 'tres_fort', intervals_copy: 'not_connected', deduplicated: false } });
    const [row] = (await api(jwt, '/state')).body.external_activities;
    expect(row).toMatchObject({ id: fullId, date, sport: 'run', kind: 'run', moving_time_sec: 3600,
      start_date_local_ms: Date.parse(date + 'T08:04:00Z'), distance_m: 8300.5, effort: 7,
      source: 'manual', effective_load: 100, load_method: 'effort', manual_notes: v.notes, raw: null });
    expect((await api(other.jwt, '/state')).body.external_activities).toEqual([]);
    const group = await createGroup(env.DB, id, 'Synthetic');
    const feed = await getGroupFeed(env.DB, group.id, null, null, 20, id);
    expect(feed).toMatchObject([{ id: fullId, ride: { distance_m: 8300.5, sport: 'run' } }]);
    expect(JSON.stringify(feed)).not.toContain(v.notes);
    const diagnostic = await diagnosticsActivity(env.DB, id, fullId);
    expect(diagnostic).toMatchObject({ ok: true, body: { activity: { raw: null, name: 'Run' } } });
    expect(JSON.stringify(diagnostic)).not.toContain(v.notes);
    expect((await api(jwt, manual, 'POST', { ...v, id: v.id.toUpperCase() })).body.deduplicated).toBe(true);
    expect((await api(jwt, manual, 'POST', { ...v, effort: 3 })).status).toBe(409);
    expect((await api(jwt, manual, 'POST', { ...v, copy_to_intervals: false, copy_generation: null })).status).toBe(409);
    const delta = '/state?activities_since=' + row.synced_at;
    expect((await api(jwt, delta)).body.external_activities).toEqual([]);
    const rating = await api(jwt, '/activities/' + encodeURIComponent(fullId) + '/effort', 'PUT', { effort: 5 });
    expect(rating.body.activity).toMatchObject({ effort: 5, manual_notes: v.notes, raw: null });
    expect((await api(jwt, manual, 'POST', v)).body.deduplicated).toBe(true);
    expect((await api(jwt, '/state')).body.external_activities[0].effort).toBe(5);
    const path = manual + '/' + encodeURIComponent(fullId);
    expect((await api(other.jwt, path, 'DELETE')).status).toBe(404);
    expect((await api(jwt, path, 'DELETE')).status).toBe(200);
    expect((await api(jwt, delta)).body.external_activities).toMatchObject([{ id: fullId, deleted_at: expect.any(Number) }]);
    expect((await api(jwt, manual, 'POST', v)).status).toBe(409);
    expect((await api(jwt, '/state')).body.external_activities).toEqual([]);
  });

  it('keeps missing load unknown and prefers measured pace to a reported effort', async () => {
    const { jwt, id } = await owner();
    const entry = makeEntry();
    await api(jwt, manual, 'POST', entry);
    const first = (await api(jwt, '/state')).body.external_activities;
    expect(first).toMatchObject([{ load_method: null, effective_load: null }]);
    await env.DB.prepare(`INSERT INTO athlete_thresholds
      (id,user_id,sport,metric,value,effective_date,source,created_at)
      VALUES (?1,?2,'run','threshold_pace_s_per_km',360,?3,'member',?4)`)
      .bind(crypto.randomUUID(), id, date, Date.now()).run();
    const logged = await api(jwt, manual, 'POST', { ...makeEntry(), distance_m: 10000, effort: 2 });
    expect(logged.status).toBe(201);
    const rows = (await api(jwt, '/state')).body.external_activities;
    expect(rows).toHaveLength(2);
    expect(rows.find((r: any) => r.id === logged.body.activity_id))
      .toMatchObject({ load_method: 'pace', effective_load: 100, effort: 2 });
  });

  it('shares the coach write path, including private aggregate pool lengths with no invented laps', async () => {
    const { jwt } = await owner();
    const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const entry = { ...makeEntry(), date: day, sport: 'swim', swim_location: 'pool', pool_length_m: 22.86,
      pool_unit: 'yd', lengths: 20, effort: 5, avg_hr: 148, notes: 'private detail' };
    const { id: activity_id, sport: type, ...shared } = entry;
    const logged = await tool('log_activity', { ...shared, type, activity_id });
    expect(logged).toMatchObject({ ok: true, distance_m: 457.2, intervals_copy: 'not_requested' });
    expect((await api(jwt, manual, 'POST', entry)).body).toMatchObject({
      activity_id: logged.activity_id, deduplicated: true });
    const path = '/activities/' + encodeURIComponent(logged.activity_id) + '/swim';
    expect((await api(jwt, path)).body).toMatchObject({
      swim: { location: 'pool', lengths: [], pool_unit: 'yd', pool_length_m: 22.86 },
      summary: { length_count: 20, strokes: null, swolf: null, stroke_breakdown: [] },
    });
    expect((await api((await unconnected()).jwt, path)).status).toBe(404);
    const recent = await tool('get_recent_activities', {});
    expect(recent.activities).toMatchObject([{ id: logged.activity_id, sport: 'swim', distance_m: 457.2, effort: 5 }]);
    expect(JSON.stringify(recent)).not.toMatch(/pool_length|private detail/);
    expect(await tool('delete_activity', { id: logged.activity_id })).toEqual({
      ok: true, destination: 'tres_fort', id: logged.activity_id });
    expect((await api(jwt, path)).status).toBe(404);
    const audits = (await env.DB.prepare("SELECT actor,tool FROM audit_log WHERE tool IN ('log_activity','delete_activity')").all()).results;
    expect(audits).toHaveLength(2);
    expect(audits.every(x => x.actor === 'mcp')).toBe(true);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM notes WHERE author='coach'").first('n')).toBe(2);
  });

  it('replays fractional distances across REST and MCP using the same precision', async () => {
    const { jwt } = await owner();
    const entry = { ...makeEntry(), distance_m: 4988.9664 };
    const { id: activity_id, sport: type, ...shared } = entry;
    const first = await api(jwt, manual, 'POST', entry);
    expect(first.body.distance_m).toBe(4989);
    expect(await tool('log_activity', { ...shared, type, activity_id })).toMatchObject({
      activity_id: first.body.activity_id, deduplicated: true, distance_m: 4989 });
  });

  it('reserves member UUIDs across legacy and manual logging, including tombstones', async () => {
    const { jwt } = await owner();
    const entry = { ...makeEntry(), sport: 'pilates' };
    const legacy = { activity_id: entry.id, type: entry.sport, date: entry.date };
    const timed = { ...legacy, duration_s: entry.duration_s };
    expect(await tool('log_activity', legacy)).toMatchObject({ ok: true, destination: 'local' });
    expect(await tool('log_activity', timed)).toMatchObject({ error: 'activity_conflict' });
    expect((await api((await unconnected()).jwt, manual, 'POST', entry)).status).toBe(201);
    expect(await tool('delete_activity', { id: entry.id })).toMatchObject({ ok: true });
    expect((await api(jwt, manual, 'POST', entry)).status).toBe(409);
    const id = crypto.randomUUID();
    const saved = await tool('log_activity', { ...timed, activity_id: id });
    expect(saved).toMatchObject({ ok: true, destination: 'tres_fort' });
    expect(await tool('log_activity', { ...legacy, activity_id: id })).toMatchObject({ error: 'activity_conflict' });
    expect(await tool('delete_activity', { id: saved.activity_id })).toMatchObject({ ok: true });
    expect((await api(jwt, '/activities', 'POST', {
      id: id.toUpperCase(), type: 'pilates', date, logged_at: Date.now(),
    })).status).toBe(409);
  });

  it('preserves a cached pre-upgrade provider-only receipt', async () => {
    const { jwt, id } = await owner();
    const entry = makeEntry();
    await env.DB.prepare(`INSERT INTO external_activities
      (id,user_id,source,external_id,date,kind,name,raw,synced_at)
      VALUES ('old',?1,'intervals','old',?2,'run','Run',?3,?4)`)
      .bind(id, date, JSON.stringify({ external_id: 'tresfort:activity:' + entry.id.toUpperCase() }), Date.now()).run();
    expect((await api(jwt, manual, 'POST', entry)).status).toBe(409);
    expect(await tool('log_activity', { type: 'pilates', activity_id: entry.id }))
      .toMatchObject({ error: 'activity_conflict' });
  });

  it('saves locally without sending an offline copy to a replacement connection', async () => {
    const { jwt, id } = await owner();
    const copy_generation = (await resolveIntervalsCredential(env.DB, env, id))!.generation;
    const entry = { ...makeEntry(), copy_to_intervals: true, copy_generation };
    await env.DB.prepare(`UPDATE users SET intervals_credential_generation = intervals_credential_generation+1,
      intervals_athlete_id='i98765' WHERE id=?1`).bind(id).run();
    let sends = 0;
    fetchMock.get('https://intervals.icu').intercept({ method: 'POST', path: '/api/v1/athlete/i98765/activities/manual',
      body: body => body.includes(entry.id) }).reply(500, () => { sends++; return {}; });
    expect(await api(jwt, manual, 'POST', entry)).toMatchObject({ status: 201,
      body: { ok: true, intervals_copy: 'not_connected' } });
    expect((await api(jwt, manual, 'POST', entry)).body.deduplicated).toBe(true);
    expect((await api(jwt, manual, 'POST', { ...entry, copy_generation: copy_generation + 1 })).status).toBe(409);
    expect(sends).toBe(0);
    expect((await api(jwt, '/state')).body.external_activities).toHaveLength(1);
  });

  it('allows one external POST, suppresses its exact echo even on later sync, and keeps legacy/other rows', async () => {
    const { jwt, id } = await owner();
    const copy_generation = (await resolveIntervalsCredential(env.DB, env, id))!.generation;
    const entry = { ...makeEntry(), copy_generation, copy_to_intervals: true, distance_m: 6200, effort: 4 };
    let sends = 0;
    const echo = { id: 'new', external_id: 'tresfort:activity:manual:' + entry.id, name: 'Run',
      type: 'Run', start_date_local: date + 'T08:04:00', moving_time: 3600, distance: 6200 };
    fetchMock.get('https://intervals.icu').intercept({ method: 'POST', path: '/api/v1/athlete/i12345/activities/manual',
      body: body => body.includes(entry.id) })
      .reply(200, () => { sends++; return echo; }).persist();
    const attempts = await Promise.all([api(jwt, manual, 'POST', entry), api(jwt, manual, 'POST', entry)]);
    expect(attempts.map(r => r.body.deduplicated).sort()).toEqual([false, true]);
    expect(attempts.find(r => !r.body.deduplicated)?.body.intervals_copy).toBe('copied');
    expect((await api(jwt, manual, 'POST', entry)).body.intervals_copy).toBe('copied');
    expect(sends).toBe(1);
    const sync = () => syncExternalActivities(env.DB, env, { userId: id, today: date, pastDays: 2,
      fetcher: async () => ({ ok: true, status: 200, json: async () => [
        echo, { ...echo, id: 'old', external_id: 'tresfort:activity:' + entry.id },
        { ...echo, id: 'watch', external_id: null },
      ] }),
    });
    expect((await sync()).status).toBe('ok');
    const seen = async () => (await api(jwt, '/state')).body.external_activities.map((a: any) => a.external_id).sort();
    expect(await seen()).toEqual([entry.id, 'old', 'watch'].sort());
    expect((await api(jwt, manual + '/' + attempts[0]!.body.activity_id, 'DELETE')).status).toBe(200);
    expect((await sync()).status).toBe('ok');
    expect(await seen()).toEqual(['old', 'watch']);
  });

  it.each([403, 500])('keeps the accepted log and read credential after a copy HTTP %i', async status => {
    const { jwt, id } = await owner();
    const copy_generation = (await resolveIntervalsCredential(env.DB, env, id))!.generation;
    const entry = { ...makeEntry(), copy_generation, copy_to_intervals: true };
    let sends = 0;
    fetchMock.get('https://intervals.icu').intercept({ method: 'POST', path: '/api/v1/athlete/i12345/activities/manual',
      body: body => body.includes(entry.id) })
      .reply(status, () => { sends++; return { error: 'synthetic' }; }).persist();
    expect(await api(jwt, manual, 'POST', entry)).toMatchObject({ status: 201,
      body: { ok: true, intervals_copy: 'unconfirmed', deduplicated: false } });
    expect((await api(jwt, manual, 'POST', entry)).body.deduplicated).toBe(true);
    expect(sends).toBe(1);
    expect((await api(jwt, '/state')).body.external_activities).toHaveLength(1);
    expect((await getUserIntervalsCreds(env.DB, id, env.CREDENTIAL_ENCRYPTION_KEY)).athlete_id).toBe('i12345');
  });
});
