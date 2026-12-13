// classes-on-the-plan P0: studio classes the iPhone matches in its calendar.
// Covers the window sync (add, move, cancel, dismiss, attendance kept), the
// /api/state classes_since cursor, validation, member isolation, audit,
// export and account deletion.
import { env, applyD1Migrations, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueAppJwt } from '../src/auth';
import { exportUserData } from '../src/db';

const BASE = 'https://lift-coach.test';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

async function makeUser(): Promise<{ id: string; jwt: string }> {
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO users (id,apple_sub,email,display_name,created_at) VALUES (?1,?2,?3,?4,?5)')
    .bind(id, `sub-${id}`, `${id}@test`, 'Member', Date.now()).run();
  return { id, jwt: await issueAppJwt(id, 'test-secret') };
}

const H = (jwt: string) => ({ 'content-type': 'application/json', Authorization: `Bearer ${jwt}` });
async function key(label: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(label));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const yoga = async (label: string, date: string, extra: Record<string, unknown> = {}) => ({
  source_key: await key(label), date, start_time: '18:00', duration_min: 60,
  sport: 'yoga', title: 'Vinyasa Flow', studio: 'Juniper Yoga', ...extra,
});

const PHONE = '6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b';
const IPAD = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d';
async function sync(jwt: string, from: string, to: string, classes: unknown[], device = PHONE) {
  return SELF.fetch(`${BASE}/api/classes/calendar`, {
    method: 'PUT', headers: H(jwt), body: JSON.stringify({ device, from, to, classes }),
  });
}
async function synced(jwt: string, from: string, to: string, classes: unknown[], device = PHONE) {
  const r = await sync(jwt, from, to, classes, device);
  expect(r.status).toBe(200);
  return (await r.json<{ classes: any[] }>()).classes;
}
async function state(jwt: string, classesSince = 0) {
  const r = await SELF.fetch(`${BASE}/api/state?classes_since=${classesSince}`, { headers: H(jwt) });
  expect(r.status).toBe(200);
  return r.json<{ classes: any[]; server_time: number }>();
}

describe('calendar class sync', () => {
  it('adds matched classes and leaves unchanged ones untouched on a repeat sync', async () => {
    const m = await makeUser();
    const a = await yoga('a', '2026-12-15');
    const b = await yoga('b', '2026-12-17', { sport: 'pilates', title: 'Reformer', studio: null, start_time: '07:30', duration_min: 50 });
    const first = await synced(m.jwt, '2026-12-14', '2026-12-31', [a, b]);
    expect(first.map((c) => [c.date, c.start_time, c.sport, c.title, c.studio, c.source])).toEqual([
      ['2026-12-15', '18:00', 'yoga', 'Vinyasa Flow', 'Juniper Yoga', 'calendar'],
      ['2026-12-17', '07:30', 'pilates', 'Reformer', null, 'calendar'],
    ]);
    const full = await state(m.jwt);
    expect(full.classes).toHaveLength(2);

    const again = await synced(m.jwt, '2026-12-14', '2026-12-31', [a, b]);
    expect(again.map((c) => [c.id, c.updated_at])).toEqual(first.map((c) => [c.id, c.updated_at]));
    expect((await state(m.jwt, full.server_time)).classes).toEqual([]);
  });

  it('moves a class, removes a cancelled one, keeps attended ones and syncs the changes', async () => {
    const m = await makeUser();
    const kept = await yoga('kept', '2026-12-15');
    const moved = await yoga('moved', '2026-12-16');
    const cancelled = await yoga('cancelled', '2026-12-18');
    const attended = await yoga('attended', '2026-12-14');
    const first = await synced(m.jwt, '2026-12-14', '2026-12-31', [kept, moved, cancelled, attended]);
    const byKey = new Map(first.map((c) => [c.source_key, c]));

    for (const [k, value] of [[kept, 'went'], [moved, 'missed'], [attended, 'went']] as const) {
      const r = await SELF.fetch(`${BASE}/api/classes/${byKey.get(k.source_key).id}/attendance`, {
        method: 'PUT', headers: H(m.jwt), body: JSON.stringify({ attendance: value }),
      });
      expect(r.status).toBe(200);
      expect((await r.json<any>()).attendance).toBe(value);
    }
    const cursor = (await state(m.jwt)).server_time;

    // The moved class keeps its id but loses the attendance of its old time;
    // the cancelled class goes; the attended class stays though it's gone
    // from the calendar.
    const second = await synced(m.jwt, '2026-12-14', '2026-12-31', [kept, { ...moved, date: '2026-12-19', start_time: '09:00' }]);
    expect(second.map((c) => [c.source_key, c.date, c.attendance])).toEqual([
      [attended.source_key, '2026-12-14', 'went'],
      [kept.source_key, '2026-12-15', 'went'],
      [moved.source_key, '2026-12-19', null],
    ]);
    expect(second.find((c) => c.source_key === moved.source_key).id).toBe(byKey.get(moved.source_key).id);

    const delta = await state(m.jwt, cursor);
    expect(delta.classes.map((c) => [c.source_key, c.deleted_at === null]).sort()).toEqual(
      [[cancelled.source_key, false], [moved.source_key, true]].sort(),
    );

    // A cancelled class that comes back is restored.
    const third = await synced(m.jwt, '2026-12-14', '2026-12-31', [kept, cancelled]);
    expect(third.map((c) => c.source_key)).toContain(cancelled.source_key);
  });

  it('only touches calendar classes inside the window it was given', async () => {
    const m = await makeUser();
    const outside = await yoga('outside', '2027-01-05');
    await synced(m.jwt, '2027-01-01', '2027-01-31', [outside]);
    await synced(m.jwt, '2026-12-01', '2026-12-31', []);
    const r = await SELF.fetch(`${BASE}/api/classes?from=2027-01-01&to=2027-01-31`, { headers: H(m.jwt) });
    expect((await r.json<{ classes: any[] }>()).classes.map((c) => c.source_key)).toEqual([outside.source_key]);
  });

  it("removes only the classes the syncing install sent, so two phones don't undo each other", async () => {
    const m = await makeUser();
    const shared = await yoga('shared', '2026-12-15');
    const phoneOnly = await yoga('phone-only', '2026-12-16');
    const ipadOnly = await yoga('ipad-only', '2026-12-17');
    await synced(m.jwt, '2026-12-14', '2026-12-31', [shared, phoneOnly]);
    await synced(m.jwt, '2026-12-14', '2026-12-31', [shared, ipadOnly], IPAD);
    const keys = (rows: any[]) => rows.map((c) => c.source_key).sort();
    // The iPad's sync keeps the phone's class it doesn't list, and the phone's
    // keeps the iPad's.
    expect(keys((await state(m.jwt)).classes)).toEqual(keys([shared, phoneOnly, ipadOnly]));
    expect(keys(await synced(m.jwt, '2026-12-14', '2026-12-31', [shared, phoneOnly])))
      .toEqual(keys([shared, phoneOnly, ipadOnly]));
    // An install removes its own class once its calendar drops it.
    expect(keys(await synced(m.jwt, '2026-12-14', '2026-12-31', [shared], IPAD)))
      .toEqual(keys([shared, phoneOnly]));
  });

  it('keeps a class both installs chose until neither lists it', async () => {
    const m = await makeUser();
    const shared = await yoga('both', '2026-12-15');
    await synced(m.jwt, '2026-12-14', '2026-12-31', [shared]);
    await synced(m.jwt, '2026-12-14', '2026-12-31', [shared], IPAD);
    const keys = (rows: any[]) => rows.map((c) => c.source_key);
    // The phone turns its source off; the iPad still lists the class.
    expect(keys(await synced(m.jwt, '2026-12-14', '2026-12-31', []))).toEqual([shared.source_key]);
    // Then the iPad drops it too.
    expect(await synced(m.jwt, '2026-12-14', '2026-12-31', [], IPAD)).toEqual([]);
    // And a phone that lists it again brings it back.
    expect(keys(await synced(m.jwt, '2026-12-14', '2026-12-31', [shared]))).toEqual([shared.source_key]);
  });

  it('keeps a class the member removed removed through later syncs', async () => {
    const m = await makeUser();
    const c = await yoga('dismiss', '2026-12-20');
    const [row] = await synced(m.jwt, '2026-12-14', '2026-12-31', [c]);
    const del = await SELF.fetch(`${BASE}/api/classes/${row.id}`, { method: 'DELETE', headers: H(m.jwt) });
    expect(del.status).toBe(200);
    expect(await synced(m.jwt, '2026-12-14', '2026-12-31', [{ ...c, title: 'Yin' }])).toEqual([]);
    const again = await SELF.fetch(`${BASE}/api/classes/${row.id}`, { method: 'DELETE', headers: H(m.jwt) });
    expect(again.status).toBe(404);

    const audit = await env.DB.prepare("SELECT tool,actor,args FROM audit_log WHERE user_id=?1 ORDER BY created_at")
      .bind(m.id).all<{ tool: string; actor: string; args: string }>();
    expect(audit.results).toEqual([{ tool: 'remove_class', actor: 'ios', args: JSON.stringify({ class_id: row.id }) }]);
  });

  it('rejects malformed syncs without changing anything', async () => {
    const m = await makeUser();
    const good = await yoga('good', '2026-12-15');
    const cases: [string, string, unknown[]][] = [
      ['2026-12-31', '2026-12-14', [good]],
      ['2026-12-14', '2027-06-30', [good]],
      ['2026-12-14', '2026-02-30', [good]],
      ['2026-12-14', '2026-12-31', [{ ...good, date: '2027-01-02' }]],
      ['2026-12-14', '2026-12-31', [{ ...good, sport: 'hot-yoga' }]],
      ['2026-12-14', '2026-12-31', [{ ...good, start_time: '24:00' }]],
      ['2026-12-14', '2026-12-31', [{ ...good, duration_min: 2 }]],
      ['2026-12-14', '2026-12-31', [{ ...good, source_key: 'raw-event-id' }]],
      ['2026-12-14', '2026-12-31', [{ ...good, title: '   ' }]],
      ['2026-12-14', '2026-12-31', [good, good]],
    ];
    for (const [from, to, classes] of cases) {
      expect((await sync(m.jwt, from, to, classes)).status).toBe(400);
    }
    expect((await sync(m.jwt, '2026-12-14', '2026-12-31', [good], 'not-a-device')).status).toBe(400);
    expect((await state(m.jwt)).classes).toEqual([]);
    const bad = await SELF.fetch(`${BASE}/api/classes/x/attendance`, {
      method: 'PUT', headers: H(m.jwt), body: JSON.stringify({ attendance: 'maybe' }),
    });
    expect(bad.status).toBe(400);
  });

  it("never shows or changes another member's classes", async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const [row] = await synced(owner.jwt, '2026-12-14', '2026-12-31', [await yoga('mine', '2026-12-15')]);
    const att = await SELF.fetch(`${BASE}/api/classes/${row.id}/attendance`, {
      method: 'PUT', headers: H(other.jwt), body: JSON.stringify({ attendance: 'went' }),
    });
    expect(att.status).toBe(404);
    expect((await SELF.fetch(`${BASE}/api/classes/${row.id}`, { method: 'DELETE', headers: H(other.jwt) })).status).toBe(404);
    expect((await state(other.jwt)).classes).toEqual([]);
    // The same calendar digest under another member is that member's own class.
    const [theirs] = await synced(other.jwt, '2026-12-14', '2026-12-31', [await yoga('mine', '2026-12-15')]);
    expect(theirs.id).not.toBe(row.id);
    expect((await state(owner.jwt)).classes[0]).toMatchObject({ id: row.id, attendance: null });
  });

  it('exports classes and deletes them with the account', async () => {
    const m = await makeUser();
    await synced(m.jwt, '2026-12-14', '2026-12-31', [await yoga('export', '2026-12-15')]);
    const exported = await exportUserData(env.DB, m.id) as any;
    expect(exported.training.planned_classes.map((c: any) => c.title)).toEqual(['Vinyasa Flow']);

    await env.DB.prepare('DELETE FROM planned_classes WHERE user_id=?1').bind(m.id).run();
    await env.DB.prepare('INSERT INTO account_deletion_receipts (user_id,idempotency_key_sha256,owner_tombstoned,deleted_at) VALUES (?1,?2,0,?3)')
      .bind(m.id, 'x'.repeat(64), Date.now()).run();
    await expect(env.DB.prepare(`INSERT INTO planned_classes
        (id,user_id,source,source_key,date,start_time,duration_min,sport,title,created_at,updated_at)
        VALUES (?1,?2,'calendar',?3,'2026-12-16','18:00',60,'yoga','Late',1,1)`)
      .bind(crypto.randomUUID(), m.id, await key('late')).run()).rejects.toThrow('deleted_user');
  });
});
