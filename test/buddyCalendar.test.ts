import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { buddyLocalTime, isCurrentBuddyUpdate } from '../src/buddyCalendar';
import { issueAppJwt } from '../src/auth';
import { createD1UsageObserver, createPlan, moveCalendarWorkout, reviveDiscardedSession, startPartnerSession } from '../src/db';
import { handleMcp } from '../src/mcp/server';
import { buddyCalendar, buddyCalendarEvidence } from '../src/services/buddyCalendar';

// Wednesday 08:00 in San Francisco.
const now = Date.parse('2026-12-16T16:00:00Z');
const today = '2026-12-16';
const yesterday = '2026-12-15';
const tuesday = now - 86400000;
const workout = 'lift';
const member = 'member';
const silent = { status: 'silent', name: null };
const rest = { status: 'rest', name: null };
const regular = { schedule: { week: { tue: workout, wed: workout } } };

beforeAll(async () => {
  const db = env.DB;
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
  await db.batch([
    db.prepare("INSERT INTO users(id,apple_sub,created_at,timezone) VALUES (?1,?1,0,'America/Los_Angeles')").bind(member),
    db.prepare("INSERT INTO plans(id,user_id,name,meta,created_at,updated_at) VALUES ('plan',?1,'Training',?2,0,0)")
      .bind(member, JSON.stringify(regular)),
    db.prepare(`INSERT INTO workouts(id,plan_id,name,order_index,created_at,updated_at)
      VALUES ('lift','plan','Strength',0,0,0),('core','plan','Core',1,0,0)`),
  ]);
});

async function setPlan(meta: unknown, updated = 0) {
  await env.DB.prepare("UPDATE plans SET meta=?1,updated_at=?2,version=version+1 WHERE id='plan'")
    .bind(JSON.stringify(meta), updated).run();
}

async function session(status: string, pin: string | null, slot = 0, date = yesterday, at = tuesday) {
  const id = crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO sessions(id,user_id,plan_id,date,workout_id,status,slot,attempt,created_at,updated_at,completed_at)
    VALUES (?1,?2,'plan',?3,?4,?5,?6,1,?7,?7,?8)`)
    .bind(id, member, date, pin, status, slot, at, status === 'completed' ? at : null).run();
  return id;
}

async function imported(source: string, raw: string | null = null, date = yesterday) {
  await env.DB.prepare(`INSERT INTO external_activities
    (id,user_id,source,external_id,date,kind,name,raw,synced_at,start_date_utc_ms,elapsed_time_sec,average_hr)
    VALUES (?1,?2,?3,?1,?4,'ride','Private activity title',?5,?6,?7,1800,147)`)
    .bind(crypto.randomUUID(), member, source, date, raw, now, tuesday).run();
}

async function manual(date: string, at: number) {
  await env.DB.prepare(`INSERT INTO activities(id,user_id,date,type,title,logged_at,source)
    VALUES (?1,?2,?3,'yoga','Private activity title',?4,'ios')`)
    .bind(crypto.randomUUID(), member, date, at).run();
}

const read = (since?: number) => buddyCalendar(env.DB, member, now, since);

describe('buddy calendar', () => {
  it('uses the member’s civil date and hour, including local midnight, DST and the push fallback', () => {
    expect(buddyLocalTime('Asia/Tokyo', now)).toEqual({ date: '2026-12-17', hour: 1 });
    expect(buddyLocalTime('America/Los_Angeles', Date.parse('2026-03-08T10:00:00Z')))
      .toEqual({ date: '2026-03-08', hour: 3 });
    for (const zone of [null, 'invalid-zone']) {
      expect(buddyLocalTime(zone, Date.parse('2026-12-16T07:59:59Z'))).toEqual({ date: yesterday, hour: 23 });
      expect(buddyLocalTime(zone, Date.parse('2026-12-16T08:00:00Z'))).toEqual({ date: today, hour: 0 });
    }
  });

  it('uses program weeks and extras, counts only through today, and checks Sunday separately on Monday', async () => {
    await setPlan({ program: { id: 'week', start: '2026-12-14', repeat: true,
      weeks: [{ week: { mon: workout, tue: workout, fri: workout, sun: workout }, extras: { wed: ['core'] } }] } });
    expect(await read()).toEqual({ date: today, hour: 8, planned: 3, done: 0,
      yesterday: { status: 'missed', name: 'Strength' }, today: { status: 'planned', name: 'Core' } });
    expect(await buddyCalendar(env.DB, member, Date.parse('2026-12-21T16:00:00Z')))
      .toMatchObject({ planned: 1, done: 0, yesterday: { status: 'missed' } });
  });

  it('does not infer a move from the same workout on another date', async () => {
    await session('skipped', null);
    await session('planned', workout, 0, today);
    expect((await read()).yesterday).toEqual({ status: 'skipped', name: 'Strength' });
  });

  it('recognizes an actual move receipt for the exact skipped attempt only', async () => {
    await setPlan({ schedule: { week: { tue: workout } } });
    vi.setSystemTime(tuesday);
    try {
      expect(await moveCalendarWorkout(env.DB, member, {
        id: crypto.randomUUID(), from_date: yesterday, to_date: today, today: yesterday, workout_id: workout,
        expected_plan_id: 'plan', expected_version: 2, expected_from_attempt: 0, expected_to_attempt: 0,
      })).toMatchObject({ ok: true });
    } finally { vi.useRealTimers(); }
    expect(await read()).toMatchObject({ yesterday: rest, today: { status: 'planned', name: 'Strength' }, planned: 1 });
    await env.DB.prepare('UPDATE sessions SET attempt=2 WHERE user_id=?1 AND date=?2').bind(member, yesterday).run();
    expect((await read()).yesterday.status).toBe('skipped');
  });

  it.each([true, false])('never alerts during a trip, even with a completion (light allowed %s)', async can_train_light => {
    await setPlan({ ...regular, trips: [{ id: 'trip', start: yesterday, end: today, type: 'travel', can_train_light }] });
    await session('completed', workout);
    expect(await read()).toMatchObject({ yesterday: silent, today: silent, planned: 0, done: 0 });
  });

  it('a separate completion fulfills the day once and an in-progress session does not count as done', async () => {
    await session('planned', workout);
    await session('completed', 'core', 1);
    await manual(yesterday, tuesday + 10000);
    await session('in_progress', workout, 0, today, now);
    expect(await read()).toEqual({ date: today, hour: 8, planned: 2, done: 1,
      yesterday: { status: 'done', name: 'Strength' }, today: { status: 'planned', name: 'Strength' } });
  });

  it('a projected rest day, discarded workout or automatic null pin creates no missed workout', async () => {
    await setPlan({});
    await session('planned', null);
    await session('discarded', workout, 0, today, now);
    await manual(yesterday, tuesday);
    expect(await read()).toMatchObject({ yesterday: rest, today: rest, planned: 0, done: 0 });
  });

  it('reads dated pins and imported plans without sharing imported titles', async () => {
    await setPlan({});
    vi.setSystemTime(tuesday);
    try {
      await handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'set_planned_session', arguments: { date: yesterday, day: 'Core' } } }, env, member);
    } finally { vi.useRealTimers(); }
    await env.DB.prepare(`INSERT INTO external_events(id,user_id,source,external_id,date,kind,title,synced_at)
      VALUES ('event',?1,'intervals','event',?2,'ride','Secret event',?3)`).bind(member, today, now).run();
    expect(await read()).toMatchObject({ planned: 2, yesterday: { status: 'missed', name: 'Core' },
      today: { status: 'planned', name: null } });
    await env.DB.prepare("UPDATE workouts SET name='shit' WHERE id='core'").run();
    expect((await read()).yesterday.name).toBeNull();
  });

  it('does not invent historical commitments after a date or schedule edit', async () => {
    await setPlan({}, now);
    expect((await read()).yesterday).toEqual(silent);
    const document = JSON.stringify({ schema_version: 2, plan: { name: 'Before', meta: JSON.stringify(regular) },
      workouts: [{ id: workout, name: 'Old name', exercises: [] }] });
    await env.DB.prepare(`INSERT INTO plan_snapshots(id,user_id,plan_id,version,document,actor,operation,created_at)
      VALUES ('old',?1,'plan',1,?2,'ios','set_schedule',?3)`).bind(member, document, tuesday).run();
    expect(await read()).toMatchObject({ planned: 1, yesterday: { status: 'missed', name: 'Old name' }, today: rest });
    await setPlan({ trips: [{ id: 'away', start: yesterday, end: yesterday, type: 'travel' }] }, now);
    expect((await read()).yesterday).toEqual(silent);
    await setPlan({}, now);
    await session('planned', 'core', 0, yesterday, now);
    expect((await read()).yesterday).toEqual(silent);
  });

  it('batches multiple historic plan versions and uses each date’s last local revision', async () => {
    const sunday = Date.parse('2026-12-20T16:00:00Z');
    await setPlan({}, sunday);
    // The first two timestamps are both Monday in Pacific time. The second
    // supersedes a mistaken Monday workout before the day ends.
    for (const [i, stamp, week] of [
      [1, '2026-12-14T23:00:00Z', { mon: workout }],
      [2, '2026-12-15T06:30:00Z', { tue: workout }],
      [3, '2026-12-16T18:00:00Z', { wed: workout, thu: workout }],
      [4, '2026-12-18T19:00:00Z', { sat: 'core' }],
    ] as const) {
      const document = JSON.stringify({ schema_version: 2, plan: { meta: JSON.stringify({ schedule: { week } }) },
        workouts: [{ id: workout, name: 'Strength', exercises: [] }, { id: 'core', name: 'Core', exercises: [] }] });
      await env.DB.prepare(`INSERT INTO plan_snapshots(id,user_id,plan_id,version,document,actor,operation,created_at)
        VALUES (?1,?2,'plan',?3,?4,'web','set_schedule',?5)`)
        .bind(crypto.randomUUID(), member, i, document, Date.parse(stamp)).run();
    }
    const observer = createD1UsageObserver(env.DB);
    expect(await buddyCalendar(observer.db, member, sunday)).toMatchObject({
      planned: 4, done: 0, yesterday: { status: 'missed', name: 'Core' }, today: rest,
    });
    expect(observer.usage.query_count).toBeLessThanOrEqual(8);
    expect(observer.usage.rows_written).toBe(0);
  });

  it.each(['garmin', 'whoop', 'healthkit', 'health_connect', 'unknown'])('suppresses %s-only days and allows independent evidence', async source => {
    await imported(source);
    await imported(source, null, today);
    expect(await read()).toEqual({ date: today, hour: 8, yesterday: silent, today: silent, planned: 0, done: 0 });
    await manual(yesterday, tuesday);
    expect(await read()).toMatchObject({ planned: 1, done: 1, yesterday: { status: 'done' }, today: silent });
  });

  it('never publishes a Garmin-attributed Intervals day or a removed activity', async () => {
    await imported('intervals', '{"device_name":"Garmin Watch"}');
    await imported('recording', null, today);
    await env.DB.prepare("UPDATE external_activities SET deleted_at=?1 WHERE source='recording'").bind(now).run();
    expect(await read()).toMatchObject({ yesterday: silent, today: { status: 'planned' }, done: 0 });
  });

  it.each(['intervals', 'healthkit', 'health_connect', 'recording', 'fit'])('limits %s evidence to a status with consent', async source => {
    await env.DB.prepare('UPDATE users SET share_health_activities=1 WHERE id=?1').bind(member).run();
    await imported(source);
    await session('completed', workout, 0, today, now - 1000);
    const evidence = await buddyCalendarEvidence(env.DB, member, now);
    expect(evidence.yesterdayCompletedAt).toBe(tuesday + 1800000);
    expect(evidence.completedAt).toBe(now - 1000);
    expect(evidence.calendar).toEqual({ date: today, hour: 8, planned: 2, done: 2,
      yesterday: { status: 'done', name: 'Strength' }, today: { status: 'done', name: 'Strength' } });
  });

  it.each([0, 1, 4])('does not share an on-demand substitute even at attempt %i', async attempt => {
    const id = await session('completed', 'core');
    await env.DB.prepare('UPDATE sessions SET attempt=?2 WHERE id=?1').bind(id, attempt).run();
    expect((await read()).yesterday).toEqual({ status: 'done', name: 'Strength' });
    await setPlan({});
    expect((await read()).yesterday).toEqual(rest);
  });

  it('does not disclose a partner start or send a miss on an unscheduled day', async () => {
    const db = env.DB;
    const workoutId = crypto.randomUUID();
    vi.setSystemTime(tuesday);
    try {
      const plan = await createPlan(db, member, 'Training');
      await db.prepare(`INSERT INTO workouts(id,plan_id,name,order_index,created_at,updated_at)
        VALUES (?1,?2,'Private partner workout',0,0,0)`).bind(workoutId, plan.id).run();
      await db.prepare('UPDATE workout_write_fence SET enabled=1,activated_at=1 WHERE id=1').run();
      const result = await startPartnerSession(db, member, {
        id: crypto.randomUUID(), session_id: crypto.randomUUID(), partner_workout_id: crypto.randomUUID(),
        date: yesterday, workout_id: workoutId, expected_plan_id: plan.id, expected_version: plan.version, expected_attempt: 0,
      });
      expect(result).toMatchObject({ session: { kind: 'planned', status: 'in_progress', attempt: 1 } });
    } finally { vi.useRealTimers(); }
    expect((await buddyCalendar(db, member, tuesday)).today).toEqual(rest);
    expect(await read()).toMatchObject({ yesterday: rest, planned: 0, done: 0 });
  });

  it('requires a matching REST receipt and rejects it after a discarded restart', async () => {
    await setPlan({});
    const date = '2037-01-05';
    const when = Date.parse('2037-01-05T18:00:00Z');
    const jwt = await issueAppJwt(member, env.APP_JWT_SECRET);
    const assigned = await SELF.fetch(`https://test/api/calendar/${date}`, {
      method: 'PUT', headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
      body: JSON.stringify({ workout_id: 'core', expected_attempt: 0 }),
    });
    expect(assigned.status).toBe(200);
    const { session: { id } } = await assigned.json<{ session: { id: string } }>();
    expect((await buddyCalendar(env.DB, member, when)).today).toEqual({ status: 'planned', name: 'Core' });
    await env.DB.prepare("UPDATE sessions SET status='completed',completed_at=?2 WHERE id=?1").bind(id, when).run();
    expect((await buddyCalendar(env.DB, member, when)).today).toEqual({ status: 'done', name: 'Core' });
    await env.DB.prepare("UPDATE sessions SET status='discarded' WHERE id=?1").bind(id).run();
    expect(await reviveDiscardedSession(env.DB, member, id, 1, 'core')).toMatchObject({ attempt: 2, status: 'planned' });
    expect((await buddyCalendar(env.DB, member, when)).today).toEqual(rest);
    expect((await buddyCalendar(env.DB, member, when + 86400000)).yesterday).toEqual(rest);
  });

  it('retains an independent extra even after the main workout is skipped', async () => {
    await setPlan({ schedule: { week: { tue: workout }, extras: { tue: ['core'] } } });
    await session('skipped', null);
    expect((await read()).yesterday).toEqual({ status: 'missed', name: 'Core' });
  });

  it('suppresses skip decisions made before the pair was accepted', async () => {
    await session('skipped', null);
    expect((await read(tuesday + 1)).yesterday).toEqual(silent);
  });

  it('invalidates only the affected derived updates after new evidence arrives', async () => {
    const before = await read();
    expect(isCurrentBuddyUpdate(before, 'missed_upcoming', today)).toBe(true);
    expect(isCurrentBuddyUpdate(before, 'missed', yesterday)).toBe(false);
    await manual(today, now);
    const after = await read();
    expect(isCurrentBuddyUpdate(after, 'missed_upcoming', today)).toBe(false);
    expect(isCurrentBuddyUpdate(after, 'upcoming', today)).toBe(false);
    expect(isCurrentBuddyUpdate(after, 'missed', today)).toBe(true);
    expect(isCurrentBuddyUpdate(after, 'finished', today)).toBe(true);
    expect(isCurrentBuddyUpdate(after, 'finished', yesterday)).toBe(false);
    await imported('garmin');
    const limited = await read();
    expect(isCurrentBuddyUpdate(limited, 'missed', today)).toBe(false);
    expect(isCurrentBuddyUpdate(limited, 'skipped', today)).toBe(false);
    expect(isCurrentBuddyUpdate(limited, 'reply', yesterday)).toBe(true);
  });

  it('drops completion evidence when health sharing is revoked', async () => {
    await env.DB.prepare('UPDATE users SET share_health_activities=1 WHERE id=?1').bind(member).run();
    await imported('healthkit');
    expect((await read()).yesterday.status).toBe('done');
    await env.DB.prepare('UPDATE users SET share_health_activities=0 WHERE id=?1').bind(member).run();
    const evidence = await buddyCalendarEvidence(env.DB, member, now);
    expect(evidence.calendar.yesterday).toEqual(silent);
    expect(evidence.yesterdayCompletedAt).toBeNull();
  });

  it('never shares days before acceptance or a same-day completion from before acceptance', async () => {
    await manual(yesterday, tuesday);
    expect(await read(now - 60000)).toMatchObject({ planned: 1, done: 0, yesterday: silent, today: { status: 'planned' } });
    await session('completed', workout, 0, today, now - 120000);
    expect(await read(now - 60000)).toMatchObject({ planned: 0, done: 0, yesterday: silent, today: silent });
  });
});
