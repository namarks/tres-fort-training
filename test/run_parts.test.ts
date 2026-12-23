// Running and walking parts of a run (src/runParts.ts, migration 0086,
// docs/plans/run-detail-charts P9): a walked last mile doesn't bury the
// running pace, and the whole run stays stored as it was recorded. All runs
// here are fictional. No real network: an injected fetcher for the sync.
import { env, applyD1Migrations, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { encodeRoute, type RoutePoint } from '../src/activityRoute';
import { issueAppJwt } from '../src/auth';
import {
  backfillRunParts, dedupeHealthKitAgainstIntervals, importFitActivity, refreshRunParts, storeRecordedRun, syncExternalActivities,
} from '../src/db';
import type { FitActivity } from '../src/fitFile';
import { findRunParts, scaleRunParts, type DistancePoint, type RunPart } from '../src/runParts';
import { RUN_PARTS_PER_PASS } from '../src/services/runParts';
import type { Env, ExternalActivityRow } from '../src/types';
import fixture from '../ios/TresFortTests/Fixtures/RunParts.json';

const BASE = 'https://tres-fort.test';
const START_MS = Date.parse('2026-10-24T15:00:00Z');
const TODAY = '2026-10-24';

type Leg = readonly [seconds: number, mps: number];

/** One point a second along legs of [seconds, meters a second]. */
function trackOf(legs: readonly Leg[]): DistancePoint[] {
  const points = [{ t: 0, d: 0 }];
  let t = 0;
  let d = 0;
  for (const [seconds, mps] of legs) {
    for (let i = 0; i < seconds; i++) points.push({ t: ++t, d: (d += mps) });
  }
  return points;
}

/** 2 miles run at 8:00, then a mile walked at 18:00. */
const RUN_THEN_WALK: Leg[] = [[960, 3.3528], [1080, 1.4902]];
const METERS_PER_DEGREE = (6_371_008.8 * Math.PI) / 180;

/** Legs as GPS fixes heading north. */
const fixes = (legs: readonly Leg[]): RoutePoint[] => trackOf(legs)
  .map((p) => ({ t: START_MS + p.t * 1000, lat: 45 + p.d / METERS_PER_DEGREE, lon: -122, alt: 20 }));

const ran = (parts: RunPart[]) => parts.filter((p) => p.kind === 'run')
  .reduce((sum, p) => ({ s: sum.s + p.moving_s, m: sum.m + p.distance_m }), { s: 0, m: 0 });
const kinds = (parts: RunPart[] | null) => parts?.map((p) => p.kind) ?? null;

describe('findRunParts', () => {
  for (const c of fixture.cases) {
    it(`${c.name}: ${c.why}`, () => {
      const parts = findRunParts(trackOf(c.legs as unknown as Leg[]), { moving_s: c.moving_s, distance_m: c.distance_m });
      expect(parts).toEqual(c.parts);
      if (!parts) return;
      // The whole workout is all there: the parts follow on and add up to it.
      expect(parts.reduce((s, p) => s + p.moving_s, 0)).toBe(c.moving_s);
      expect(parts.reduce((m, p) => m + p.distance_m, 0)).toBeCloseTo(c.distance_m, 1);
      parts.forEach((p, i) => expect(p.start_s).toBe(i === 0 ? 0 : parts[i - 1]!.start_s + parts[i - 1]!.moving_s));
    });
  }

  it('skips points that go backwards and says nothing without a track', () => {
    const track = trackOf(RUN_THEN_WALK);
    const noisy = [...track.slice(0, 500), { t: 400, d: 9000 }, { t: 499.5, d: 2 }, { t: Number.NaN, d: 1 }, ...track.slice(500)];
    const totals = { moving_s: 2040, distance_m: track.at(-1)!.d };
    expect(findRunParts(noisy, totals)).toEqual(findRunParts(track, totals));
    expect(findRunParts([], totals)).toBeNull();
    expect(findRunParts(track, { moving_s: Number.NaN, distance_m: 5000 })).toBeNull();
  });
});

describe('scaleRunParts', () => {
  it('puts one copy\'s parts on another\'s totals, adding up exactly', () => {
    const stored = JSON.stringify(findRunParts(trackOf([[300, 1.4], [901, 3.31], [777, 1.37]]), { moving_s: 1978, distance_m: 4466.8 }));
    const scaled = JSON.parse(scaleRunParts(stored, { moving_time_sec: 1951, distance_m: 4501.3 })!) as RunPart[];
    expect(kinds(scaled)).toEqual(['walk', 'run', 'walk']);
    expect(scaled.reduce((s, p) => s + p.moving_s, 0)).toBe(1951);
    expect(scaled.reduce((m, p) => m + p.distance_m, 0)).toBeCloseTo(4501.3, 1);
    expect(scaled[2]!.start_s).toBe(scaled[0]!.moving_s + scaled[1]!.moving_s);
    // The same totals change nothing.
    expect(scaleRunParts(stored, { moving_time_sec: 1978, distance_m: 4466.8 })).toBe(stored);
    // Too far apart to be the same stretch of running, or nothing to say.
    expect(scaleRunParts(stored, { moving_time_sec: 1500, distance_m: 4466.8 })).toBeNull();
    expect(scaleRunParts(stored, { moving_time_sec: null, distance_m: 4466.8 })).toBeNull();
    expect(scaleRunParts(null, { moving_time_sec: 1978, distance_m: 4466.8 })).toBeNull();
  });
});

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

async function member(): Promise<{ id: string; jwt: string }> {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO users (id,apple_sub,created_at,intervals_api_key,intervals_athlete_id) VALUES (?1,?1,?2,?3,?4)`,
  ).bind(id, Date.now(), `key-${id}`, `athlete-${id}`).run();
  return { id, jwt: await issueAppJwt(id, 'test-secret') };
}

const read = async (id: string) =>
  (await env.DB.prepare('SELECT * FROM external_activities WHERE id = ?1').bind(id).first<ExternalActivityRow>())!;
const partsOf = (row: ExternalActivityRow) => (row.run_parts ? JSON.parse(row.run_parts) as RunPart[] : null);

/** A run recorded in the app. */
async function record(userId: string, legs: readonly Leg[]) {
  const track = trackOf(legs);
  const end = track.at(-1)!;
  const result = await storeRecordedRun(env.DB, userId, {
    recording_id: crypto.randomUUID(), date: TODAY, name: null,
    run: {
      start_utc_ms: START_MS, elapsed_sec: end.t, moving_sec: end.t, distance_m: end.d, calories: null,
      avg_hr: null, max_hr: null, hr: [], hr_start_ms: START_MS, segments: [fixes(legs)],
    } as Parameters<typeof storeRecordedRun>[2]['run'],
  });
  return result.activity;
}

async function putPace(jwt: string, id: string, body: unknown) {
  const r = await SELF.fetch(`${BASE}/api/activities/${encodeURIComponent(id)}/pace`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json<any>() };
}

/** The same run as intervals.icu lists it, the winner over the recording. */
async function cacheIntervalsCopy(userId: string, externalId: string, moving: number, meters: number) {
  const id = `intervals:activity:${userId}:${externalId}`;
  await env.DB.prepare(
    `INSERT INTO external_activities
       (id,user_id,source,external_id,date,start_date_local_ms,start_date_utc_ms,kind,name,moving_time_sec,distance_m,raw,synced_at)
     VALUES (?1,?2,'intervals',?3,?4,?5,?5,'run','Run',?6,?7,'{}',?8)`,
  ).bind(id, userId, externalId, TODAY, START_MS, moving, meters, Date.now()).run();
  await dedupeHealthKitAgainstIntervals(env.DB, userId);
  return id;
}

describe('a run recorded in the app', () => {
  it('keeps the whole run and says which part was walked, with no plan', async () => {
    const me = await member();
    const row = await record(me.id, RUN_THEN_WALK);
    // Nothing recorded changed.
    expect(row.moving_time_sec).toBe(2040);
    expect(row.distance_m).toBeCloseTo(4828, 0);
    const parts = partsOf(row)!;
    expect(kinds(parts)).toEqual(['run', 'walk']);
    const { s, m } = ran(parts);
    expect((s / m) * 1609.344).toBeGreaterThan(476);
    expect((s / m) * 1609.344).toBeLessThan(484);

    const state = await (await SELF.fetch(`${BASE}/api/state`, { headers: { Authorization: `Bearer ${me.jwt}` } })).json<any>();
    const sent = state.external_activities.find((a: any) => a.id === row.id);
    expect(sent).toMatchObject({ moving_time_sec: 2040, run_parts: row.run_parts, pace_basis: null });
  });

  it('leaves a steady run without parts, and a walk as one walking part', async () => {
    const me = await member();
    const steady = await record(me.id, [[1500, 3.2]]);
    expect(steady.run_parts).toBeNull();
    expect(steady.run_parts_key).not.toBeNull();
    const other = await member();
    const walk = await record(other.id, [[1800, 1.4]]);
    expect(partsOf(walk)).toEqual([{ kind: 'walk', start_s: 0, moving_s: 1800, distance_m: 2520 }]);
    expect(walk).toMatchObject({ kind: 'run', moving_time_sec: 1800 });
  });

  it('follows the run to its intervals.icu copy, and looks again only when the totals change', async () => {
    const me = await member();
    const recording = await record(me.id, RUN_THEN_WALK);
    const copy = await cacheIntervalsCopy(me.id, 'i1', 2030, 4800);
    expect(await read(recording.id)).toMatchObject({ duplicate_of: copy });
    const before = await read(copy);
    expect(before.run_parts).toBeNull();
    expect(await refreshRunParts(env.DB, me.id)).toBe(1);
    const found = await read(copy);
    expect(kinds(partsOf(found))).toEqual(['run', 'walk']);
    expect(partsOf(found)!.reduce((s, p) => s + p.moving_s, 0)).toBe(2030);
    expect(partsOf(found)!.reduce((m, p) => m + p.distance_m, 0)).toBeCloseTo(4800, 1);
    // Delivered to clients that already had the row.
    expect(found.synced_at).toBeGreaterThan(before.synced_at);

    expect(await refreshRunParts(env.DB, me.id)).toBe(0);
    expect((await read(copy)).synced_at).toBe(found.synced_at);
    await env.DB.prepare('UPDATE external_activities SET moving_time_sec = 2040 WHERE id = ?1').bind(copy).run();
    expect(await refreshRunParts(env.DB, me.id)).toBe(1);
    expect(partsOf(await read(copy))!.reduce((s, p) => s + p.moving_s, 0)).toBe(2040);
  });

  it('fills in older runs a few at a time, newest first', async () => {
    const me = await member();
    const route = JSON.stringify(encodeRoute([fixes(RUN_THEN_WALK)]));
    const count = RUN_PARTS_PER_PASS + 2;
    for (let i = 0; i < count; i++) {
      const id = `healthkit:activity:${me.id}:h${i}`;
      const at = START_MS - i * 86_400_000;
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO external_activities
             (id,user_id,source,external_id,date,start_date_local_ms,start_date_utc_ms,kind,name,moving_time_sec,distance_m,synced_at)
           VALUES (?1,?2,'healthkit',?3,?4,?5,?5,'run','Run',2040,4828,1)`,
        ).bind(id, me.id, `h${i}`, new Date(at).toISOString().slice(0, 10), at),
        env.DB.prepare('INSERT INTO activity_routes (activity_id,user_id,point_count,route,created_at) VALUES (?1,?2,2041,?3,1)')
          .bind(id, me.id, route),
      ]);
    }
    expect(await refreshRunParts(env.DB, me.id)).toBe(RUN_PARTS_PER_PASS);
    expect((await read(`healthkit:activity:${me.id}:h0`)).run_parts).not.toBeNull();
    expect((await read(`healthkit:activity:${me.id}:h${count - 1}`)).run_parts).toBeNull();
    expect(await refreshRunParts(env.DB, me.id)).toBe(2);
    expect((await read(`healthkit:activity:${me.id}:h${count - 1}`)).run_parts).not.toBeNull();
    expect(await refreshRunParts(env.DB, me.id)).toBe(0);
  });

  it('fills in older runs hourly for a member who never syncs intervals.icu', async () => {
    const me = await member();
    const row = await record(me.id, RUN_THEN_WALK);
    // As a run recorded before migration 0086 is stored.
    await env.DB.prepare('UPDATE external_activities SET run_parts = NULL, run_parts_key = NULL WHERE id = ?1')
      .bind(row.id).run();
    // Other tests' members may be due too, a few members a tick.
    for (let tick = 0; tick < 20 && await backfillRunParts(env.DB) > 0;) tick += 1;
    expect((await read(row.id)).run_parts).toBe(row.run_parts);
    expect(await backfillRunParts(env.DB)).toBe(0);
  });
});

describe('PUT /api/activities/:id/pace', () => {
  it('keeps the member\'s choice of the whole workout across copies, and undoes it', async () => {
    const me = await member();
    const recording = await record(me.id, RUN_THEN_WALK);
    const chosen = await putPace(me.jwt, recording.id, { basis: 'whole' });
    expect(chosen.status).toBe(200);
    // The parts stay: only which pace leads changes.
    expect(chosen.body.activity).toMatchObject({ pace_basis: 'whole', run_parts: recording.run_parts, moving_time_sec: 2040 });
    expect(chosen.body.activity.synced_at).toBeGreaterThan(recording.synced_at);

    const copy = await cacheIntervalsCopy(me.id, 'i2', 2030, 4800);
    await refreshRunParts(env.DB, me.id);
    expect(await read(copy)).toMatchObject({ pace_basis: 'whole' });

    expect((await putPace(me.jwt, copy, { basis: null })).body.activity).toMatchObject({ pace_basis: null });
    expect((await read(recording.id)).pace_basis).toBeNull();
    await refreshRunParts(env.DB, me.id);
    expect((await read(copy)).pace_basis).toBeNull();
  });

  it('refuses other values, other activities and other members', async () => {
    const me = await member();
    const other = await member();
    const run = await record(me.id, RUN_THEN_WALK);
    expect((await putPace(me.jwt, run.id, { basis: 'run' })).status).toBe(400);
    expect((await putPace(me.jwt, run.id, {})).status).toBe(400);
    expect((await putPace(other.jwt, run.id, { basis: 'whole' })).status).toBe(404);
    const ride = `healthkit:activity:${me.id}:ride`;
    await env.DB.prepare(
      `INSERT INTO external_activities (id,user_id,source,external_id,date,kind,synced_at) VALUES (?1,?2,'healthkit','ride',?3,'ride',1)`,
    ).bind(ride, me.id, TODAY).run();
    expect((await putPace(me.jwt, ride, { basis: 'whole' })).status).toBe(404);
  });
});

describe('runs from other sources', () => {
  it('reads a watch\'s run from intervals.icu once, and stores only its parts', async () => {
    const me = await member();
    const track = trackOf(RUN_THEN_WALK);
    const listed = (id: string, date: string, extra: Record<string, unknown> = {}) => ({
      id, type: 'Run', name: 'Run', start_date_local: `${date}T08:00:00`, start_date: `${date}T15:00:00Z`,
      moving_time: 2040, distance: 4828, stream_types: ['time', 'distance'], ...extra,
    });
    const activities = [
      listed('watch', '2026-10-24'),
      listed('typed', '2026-10-23', { stream_types: [] }),
      listed('ride', '2026-10-22', { type: 'Ride', stream_types: ['time'] }),
    ];
    const asked: string[] = [];
    const sync = () => syncExternalActivities(env.DB, env as unknown as Env, {
      userId: me.id, today: TODAY,
      fetcher: async (url: string) => {
        const match = /\/activity\/([^/]+)\/streams/.exec(url);
        if (match) asked.push(match[1]!);
        return {
          ok: true, status: 200,
          json: async () => (match
            ? [{ type: 'time', data: track.map((p) => p.t) }, { type: 'distance', data: track.map((p) => p.d) }]
            : activities),
        };
      },
    });
    expect((await sync()).status).toBe('ok');
    expect(asked).toEqual(['watch']);
    const id = `intervals:activity:${me.id}:watch`;
    const row = await read(id);
    expect(kinds(partsOf(row))).toEqual(['run', 'walk']);
    expect(row).toMatchObject({ moving_time_sec: 2040, distance_m: 4828 });
    await sync();
    expect(asked).toEqual(['watch']);
    expect((await read(id)).run_parts).toBe(row.run_parts);
  });

  const fit: FitActivity = {
    kind: 'run', sport: 'run', start_utc_ms: START_MS, local_offset_sec: 0, elapsed_sec: 2040, timer_sec: 2040,
    distance_m: 4828, calories: null, avg_hr: null, max_hr: null, avg_power: null, normalized_power: null,
    ascent_m: null, hr: [], power: [], cadence: [], distance: trackOf(RUN_THEN_WALK).map((p) => ({ t: p.t, v: p.d })),
  };

  it('shows a .fit file\'s parts on the intervals.icu copy that hides it, and asks intervals.icu for nothing', async () => {
    const me = await member();
    const listed = {
      id: 'both', type: 'Run', name: 'Run', start_date_local: '2026-10-24T08:00:00', start_date: '2026-10-24T15:00:00Z',
      moving_time: 2030, distance: 4800, stream_types: ['time', 'distance'],
    };
    const asked: string[] = [];
    const sync = () => syncExternalActivities(env.DB, env as unknown as Env, {
      userId: me.id, today: TODAY,
      fetcher: async (url: string) => {
        const match = /\/activity\/([^/]+)\/streams/.exec(url);
        if (match) asked.push(match[1]!);
        // intervals.icu lists a distance stream and sends an empty one.
        return { ok: true, status: 200, json: async () => (match ? [] : [listed]) };
      },
    });
    const shown = `intervals:activity:${me.id}:both`;
    await sync();
    expect(asked).toEqual(['both']);
    const before = await read(shown);
    expect(before.run_parts).toBeNull();

    const { activity } = await importFitActivity(env.DB, me.id, crypto.randomUUID(), fit, null);
    expect(activity).toMatchObject({ duplicate_of: shown });
    const after = await read(shown);
    expect(kinds(partsOf(after))).toEqual(['run', 'walk']);
    expect(partsOf(after)!.reduce((s, p) => s + p.moving_s, 0)).toBe(2030);
    expect(after).toMatchObject({ moving_time_sec: 2030, distance_m: 4800 });
    expect(after.synced_at).toBeGreaterThan(before.synced_at);

    // Later syncs neither ask again nor change it.
    await sync();
    expect(asked).toEqual(['both']);
    expect(await read(shown)).toMatchObject({ run_parts: after.run_parts, run_parts_key: after.run_parts_key });
    expect(await refreshRunParts(env.DB, me.id)).toBe(0);
  });

  it('finds the parts of a .fit run from its distance records', async () => {
    const me = await member();
    const { activity } = await importFitActivity(env.DB, me.id, crypto.randomUUID(), fit, null);
    expect(kinds(partsOf(activity))).toEqual(['run', 'walk']);
    // Imported before Tres Fort looked for walks: the same file again adds them.
    await env.DB.prepare('UPDATE external_activities SET run_parts = NULL, run_parts_key = NULL WHERE id = ?1')
      .bind(activity.id).run();
    const again = await importFitActivity(env.DB, me.id, crypto.randomUUID(), fit, null);
    expect(again).toMatchObject({ deduplicated: true, activity: { id: activity.id, run_parts: activity.run_parts } });
    expect(again.activity.synced_at).toBeGreaterThan(activity.synced_at);
    // Once more changes nothing.
    const third = await importFitActivity(env.DB, me.id, crypto.randomUUID(), fit, null);
    expect(third.activity.synced_at).toBe(again.activity.synced_at);
    const ride = await importFitActivity(env.DB, me.id, crypto.randomUUID(),
      { ...fit, kind: 'ride', sport: 'ride', start_utc_ms: START_MS + 86_400_000 }, null);
    expect(ride.activity).toMatchObject({ run_parts: null, run_parts_key: null });
  });
});
