import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_BUDDY_SETTINGS, type BuddyAction } from '../src/buddies';
import { readBuddies, writeBuddy } from '../src/services/buddies';

// Tuesday in the member's timezone, Wednesday in the buddy's.
const now = Date.parse('2026-12-16T07:50:00Z');
const day = '2026-12-15';
const next = now + 20 * 60_000;
const tomorrow = '2026-12-16';
const uuid = () => crypto.randomUUID();
const settings = DEFAULT_BUDDY_SETTINGS;
const ok = { ok: true };
const denied = { status: 404, error: 'unavailable' };
const limited = { status: 429, error: 'daily_limit' };
const conflict = { status: 409, error: 'conflict' };

beforeAll(async () => {
  const db = env.DB;
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
  await db.batch([
    ...['Alex', 'Bailey', 'Casey', 'Dee', 'Evan', 'Stranger'].map(name => db.prepare(
      `INSERT INTO users(id,apple_sub,display_name,email,timezone,created_at) VALUES (?1,?1,?1,?2,?3,0)`)
      .bind(name, name + '@example.invalid', name === 'Alex' ? 'America/Los_Angeles' : 'Asia/Tokyo')),
    db.prepare(`INSERT INTO groups(id,name,created_by,created_at)
      VALUES ('g','Club','Alex',1),('h','Weekend','Alex',2),('x','Other','Stranger',3)`),
    db.prepare(`INSERT INTO group_members(group_id,user_id,display_name,joined_at) VALUES
      ('g','Alex',NULL,0),('g','Bailey','B',0),('g','Casey',NULL,0),('g','Dee',NULL,0),('g','Evan',NULL,0),
      ('h','Alex',NULL,0),('h','Bailey',NULL,0),('x','Bailey','Unshared nickname',0),('x','Stranger',NULL,0)`),
    db.prepare(`INSERT INTO plans(id,user_id,name,meta,created_at,updated_at)
      VALUES ('p','Alex','Private',?1,0,0)`).bind(JSON.stringify({ schedule: { week: { tue: 'w', wed: 'w' } } })),
    db.prepare(`INSERT INTO workouts(id,plan_id,name,order_index,created_at,updated_at)
      VALUES ('w','p','Upper body',0,0,0)`),
  ]);
});
const request = (buddy_id = 'Bailey'): BuddyAction => ({ id: uuid(), action: 'request', buddy_id, settings });
const write = (who: string, action: BuddyAction, at = now) => writeBuddy(env.DB, who, action, at);
const read = (who: string, at = now) => readBuddies(env.DB, who, at);
async function active(member = 'Alex', buddy = 'Bailey', at = now) {
  const ask = request(buddy);
  expect(await write(member, ask, at)).toEqual(ok);
  expect(await write(buddy, { id: uuid(), action: 'accept', pair_id: ask.id }, at)).toEqual(ok);
  return ask.id;
}
const nudge = (pair_id: string, date = day) => ({
  id: uuid(), action: 'nudge', pair_id, day: date, message: 'You got this',
} as const);

describe('directional buddies', () => {
  it('offers current shared members only, with filtered names and no email, IDs as labels or unshared groups', async () => {
    await env.DB.prepare("UPDATE users SET display_name='fuck' WHERE id='Casey'").run();
    await env.DB.prepare("UPDATE users SET display_name=NULL WHERE id='Dee'").run();
    const result = await read('Alex');
    expect(result.candidates).toHaveLength(4);
    expect(result.candidates).toContainEqual({ id: 'Bailey', name: 'B', groups: ['Club', 'Weekend'] });
    expect(result.candidates.filter(c => c.name === 'Member').map(c => c.id).sort()).toEqual(['Casey', 'Dee']);
    expect(JSON.stringify(result)).not.toMatch(/@|Unshared|Stranger|fuck|Other/);
    for (const id of ['Alex','Stranger','unknown']) expect(await write('Alex', request(id))).toEqual(denied);
  });

  it('requires consent in each direction and limits the member to three open requests or active pairs', async () => {
    const invite = request();
    const pair_id = invite.id;
    expect(await Promise.all([write('Alex', invite), write('Alex', invite)])).toEqual([ok, ok]);
    expect(await write('Alex', { ...request('Casey'), id: pair_id })).toEqual(conflict);
    const received = await read('Bailey');
    expect(received.pairs).toMatchObject([{ id: pair_id, status: 'pending', role: 'buddy', calendar: null }]);
    expect(received.updates).toMatchObject([{ kind: 'request', name: 'Alex' }]);
    expect((await read('Alex')).candidates.map(c => c.id)).not.toContain('Bailey');
    expect((await read('Casey')).pairs).toEqual([]);
    for (const who of ['Alex', 'Casey']) {
      expect(await write(who, { action: 'accept', id: uuid(), pair_id })).toEqual(denied);
    }
    expect(await write('Bailey', nudge(pair_id))).toEqual(denied);
    const accept = { action: 'accept', id: uuid(), pair_id } as const;
    expect(await write('Bailey', accept)).toEqual(ok);
    expect(await write('Bailey', accept)).toEqual(ok);
    expect((await read('Alex')).updates).toMatchObject([{ kind: 'accepted', name: 'B' }]);
    expect((await read('Bailey')).updates).toEqual([]);
    await active('Bailey', 'Alex');
    expect(await write('Alex', request('Casey'))).toEqual(ok);
    const attempts = await Promise.all(['Dee', 'Evan'].map(id => write('Alex', request(id))));
    expect(attempts.filter(a => 'ok' in a)).toHaveLength(1);
    expect((await read('Alex')).pairs.filter(p => p.role === 'member')).toHaveLength(3);
    expect((await read('Alex')).pairs.filter(p => p.role === 'buddy')).toHaveLength(1);
  });

  it('records opt-in at invitation without moving it on acceptance or unrelated edits', async () => {
    const pair_id = uuid();
    const enabled = { ...settings, finished: true };
    expect(await write('Alex', { id: pair_id, action: 'request', buddy_id: 'Bailey', settings: enabled })).toEqual(ok);
    expect(await write('Bailey', { id: uuid(), action: 'accept', pair_id }, now + 1000)).toEqual(ok);
    expect(await write('Alex', { id: uuid(), action: 'settings', pair_id, expected: enabled,
      settings: { ...enabled, names: false } }, now + 2000)).toEqual(ok);
    expect(await env.DB.prepare('SELECT finished_since,accepted_at,updated_at FROM buddy_pairs WHERE id=?1')
      .bind(pair_id).first()).toEqual({ finished_since: now, accepted_at: now + 1000, updated_at: now + 2000 });
  });

  it('only permits the requester to cancel and recipient to decline, and throttles re-requests', async () => {
    const a = request(), b = request('Casey');
    expect(await write('Alex', a)).toEqual(ok);
    expect(await write('Alex', b)).toEqual(ok);
    expect(await write('Bailey', { action: 'cancel', id: uuid(), pair_id: a.id })).toEqual(denied);
    expect(await write('Alex', { action: 'decline', id: uuid(), pair_id: a.id })).toEqual(denied);
    expect(await write('Bailey', { action: 'decline', id: uuid(), pair_id: a.id })).toEqual(ok);
    expect(await write('Alex', { action: 'cancel', id: uuid(), pair_id: b.id })).toEqual(ok);
    expect((await read('Alex')).updates).toMatchObject([{ kind: 'declined', name: 'B' }]);
    expect((await read('Casey')).updates).toEqual([]);
    expect(await write('Alex', request())).toEqual(limited);
    expect(await write('Alex', a)).toEqual(ok);
    expect((await read('Bailey')).pairs).toHaveLength(0);
    expect(await write('Alex', request(), now + 86_400_000)).toEqual(ok);
  });

  it('preserves consent but cancels pending invitations when the last shared membership ends', async () => {
    const pair_id = await active();
    const reverse = request('Alex');
    expect(await write('Bailey', reverse)).toEqual(ok);
    await env.DB.prepare("DELETE FROM group_members WHERE user_id='Bailey' AND group_id='g'").run();
    expect((await read('Alex')).pairs).toHaveLength(2);
    await env.DB.prepare("DELETE FROM group_members WHERE user_id='Bailey' AND group_id='h'").run();
    expect((await read('Alex')).pairs).toMatchObject([{ id: pair_id, status: 'active', name: 'Member' }]);
    expect(JSON.stringify((await read('Alex')).updates)).not.toContain('Bailey');
    expect(await write('Bailey', nudge(pair_id))).toEqual(ok);
    await env.DB.prepare("INSERT INTO group_members(group_id,user_id,joined_at) VALUES ('g','Bailey',0)").run();
    expect(await write('Alex', { action: 'accept', pair_id: reverse.id, id: uuid() })).toEqual(conflict);
    expect(await write('Bailey', { action: 'end', pair_id, id: uuid() })).toEqual(ok);
    expect((await read('Alex')).updates).toMatchObject([{ kind: 'ended', pair_id, message: null }]);
    expect(await write('Bailey', nudge(pair_id))).toEqual(denied);
  });

  it('ends both directions on block and on re-block, without reviving either on unblock', async () => {
    for (const at of [now, now + 86_400_000]) {
      const id = await active('Alex', 'Bailey', at);
      expect(await write('Bailey', request('Alex'), at)).toEqual(ok);
      await env.DB.prepare(`INSERT INTO group_member_blocks(blocker_id,blocked_id,created_at,active)
        VALUES ('Bailey','Alex',?1,1) ON CONFLICT DO UPDATE SET active=1`).bind(at).run();
      expect((await read('Alex', at)).candidates.map(c => c.id)).not.toContain('Bailey');
      expect(await write('Alex', request(), at)).toEqual(denied);
      expect(await write('Bailey', nudge(id), at)).toEqual(denied);
      await env.DB.prepare('UPDATE group_member_blocks SET active=0').run();
      for (const who of ['Bailey','Alex']) expect(await read(who, at)).toMatchObject({ pairs: [], updates: [] });
    }
  });

  it('does not share a silent day, member local hour, unannounced miss or hidden workout name', async () => {
    const pair_id = await active();
    const buddy = async () => (await read('Bailey', next)).pairs[0]!.calendar;
    expect(await buddy()).toEqual({ date: tomorrow, planned: 2, done: 0,
      today: { status: 'planned', name: 'Upper body' }, yesterday: { status: 'rest', name: null } });
    await env.DB.prepare(`INSERT INTO buddy_events(id,pair_id,kind,recipient_id,day,created_at)
      VALUES ('morning',?1,'missed','Bailey',?2,?3)`).bind(pair_id, tomorrow, next).run();
    expect((await buddy())!.yesterday).toEqual({ status: 'missed', name: 'Upper body' });
    const show = { action: 'settings', pair_id, id: uuid(), expected: settings, settings } as const;
    expect(await write('Bailey', { ...show, id: uuid() }, next)).toEqual(denied);
    expect(await write('Alex', show, next)).toEqual(ok);
    const hidden = { ...settings, names: false, missed: false };
    expect(await write('Alex', { ...show, id: uuid(), settings: hidden }, next)).toEqual(ok);
    expect(await write('Alex', show, next)).toEqual(ok);
    expect(await write('Alex', { ...show, id: uuid(), settings: { ...settings, hour: 9 } }, next)).toEqual(conflict);
    expect(JSON.stringify(await read('Bailey', next))).not.toContain('Upper body');
    expect(await write('Alex', { ...show, expected: hidden, id: uuid() }, next)).toEqual(ok);
    expect((await read('Bailey', next)).updates).toEqual([]);
    await env.DB.prepare(`INSERT INTO external_activities(id,user_id,source,external_id,date,kind,name,synced_at)
      VALUES ('hidden','Alex','garmin','hidden',?1,'ride','Private ride',?2)`).bind(tomorrow, next).run();
    expect((await buddy())!.today).toEqual({ status: 'rest', name: null });
    expect(JSON.stringify(await read('Bailey', next))).not.toMatch(/garmin|Private ride|silent/);
  });

  it('rechecks recent alerts after a late sync and reflects “Not today” only in the buddy view', async () => {
    const pair_id = await active();
    await env.DB.prepare(`INSERT INTO buddy_events(id,pair_id,kind,recipient_id,day,created_at)
      VALUES ('morning',?1,'skipped','Bailey',?2,?3)`).bind(pair_id, tomorrow, next).run();
    const buddy = await read('Bailey', next);
    expect(buddy.updates).toMatchObject([{ kind: 'skipped' }]);
    expect(buddy.pairs[0]!.calendar!.yesterday.status).toBe('skipped');
    expect((await read('Alex', next)).pairs[0]!.calendar!.yesterday.status).toBe('missed');
    expect((await read('Bailey', next + 86_400_000)).updates).toEqual([]);
    await env.DB.prepare(`INSERT INTO external_activities(id,user_id,source,external_id,date,kind,name,synced_at)
      VALUES ('hidden','Alex','whoop','hidden',?1,'ride','Private ride',?2)`).bind(day, next).run();
    expect((await read('Bailey', next)).updates).toEqual([]);
    expect((await read('Bailey', next)).pairs[0]!.calendar!.yesterday).toEqual({ status: 'rest', name: null });
  });

  it('suppresses reads and writes on restriction or deletion intent and cascades all account data', async () => {
    const pair_id = await active();
    const push = nudge(pair_id);
    expect(await write('Bailey', push)).toEqual(ok);
    expect(await write('Alex', { id: uuid(), action: 'reply', pair_id, day, nudge_id: push.id, message: 'On it' })).toEqual(ok);
    await env.DB.prepare("INSERT INTO group_sharing_restrictions VALUES ('Bailey',1,'other',0)").run();
    expect(await read('Bailey')).toEqual({ candidates: [], pairs: [], updates: [], invite: null });
    expect(await write('Bailey', nudge(pair_id))).toEqual(denied);
    await env.DB.prepare("UPDATE group_sharing_restrictions SET active=0").run();
    expect((await read('Alex')).updates).toEqual([]);
    await env.DB.prepare("INSERT INTO account_deletion_intents(user_id,idempotency_key_sha256,created_at) VALUES ('Bailey','x',0)").run();
    expect((await read('Alex')).pairs).toHaveLength(0);
    expect(await write('Bailey', nudge(pair_id))).toEqual(denied);
    await env.DB.prepare("DELETE FROM group_members WHERE user_id='Bailey'").run();
    await env.DB.prepare("DELETE FROM users WHERE id='Bailey'").run();
    for (const table of ['buddy_pairs', 'buddy_nudges', 'buddy_events', 'buddy_actions']) {
      expect(await env.DB.prepare(`SELECT 1 FROM ${table}`).first()).toBeNull();
    }
  });
});

describe('fixed buddy messages', () => {
  it('retains the original push setting even if a retry arrives after delivery is enabled', async () => {
    const pair_id = await active();
    const first = nudge(pair_id), second = nudge(pair_id);
    expect(await write('Bailey', first)).toEqual(ok);
    expect(await writeBuddy(env.DB, 'Bailey', first, now, true)).toEqual(ok);
    expect(await writeBuddy(env.DB, 'Bailey', second, now, true)).toEqual(ok);
    expect((await env.DB.prepare('SELECT id FROM buddy_events WHERE push_enabled=1').all()).results)
      .toEqual([{ id: second.id }]);
    expect((await read('Alex')).updates.filter(e => e.kind === 'nudge')).toHaveLength(2);
  });

  it('allows one request for a push on a planned member day, with safe retries across midnight', async () => {
    const pair_id = await active();
    const ask = { id: uuid(), action: 'ask', pair_id, day } as const;
    expect(await write('Bailey', ask)).toEqual(denied);
    expect(await write('Alex', ask)).toEqual(ok);
    expect(await write('Alex', { ...ask, id: uuid() })).toEqual(limited);
    expect(await write('Alex', ask, next)).toEqual(ok);
    expect(await write('Alex', { ...ask, id: uuid() }, next)).toMatchObject({ error: 'stale_day' });
    expect((await read('Bailey')).pairs[0]!.asked_today).toBe(true);
    expect(await write('Bailey', nudge(pair_id))).toEqual(ok);
    expect((await read('Bailey')).pairs[0]!.asked_today).toBe(false);
    expect((await read('Alex')).pairs[0]!.asked_today).toBe(true);
    expect((await read('Bailey', next)).pairs[0]!.asked_today).toBe(false);
    expect(await write('Alex', { ...ask, day: tomorrow, id: uuid() }, next)).toEqual(ok);
    expect(await write('Alex', { ...ask, day: '2026-12-17', id: uuid() }, next + 86_400_000)).toMatchObject({ error: 'not_planned' });
  });

  it('enforces fixed messages, roles and the three-nudge cap under concurrent sends', async () => {
    const pair_id = await active();
    const first = nudge(pair_id);
    expect(await write('Alex', first)).toEqual(denied);
    expect(await write('Casey', first)).toEqual(denied);
    expect(await write('Bailey', { ...first, message: 'text' } as unknown as BuddyAction)).toMatchObject({ status: 400 });
    expect(await write('Bailey', { ...first, notes: 'text' } as BuddyAction)).toMatchObject({ status: 400 });
    expect(await write('Bailey', first)).toEqual(ok);
    expect(await write('Bailey', { ...first, message: 'Want company?' })).toEqual(conflict);
    expect(await write('Bailey', first, next)).toEqual(ok);
    const results = await Promise.all([0,1,2,3].map(() => write('Bailey', nudge(pair_id))));
    expect(results.filter(r => 'ok' in r)).toHaveLength(2);
    const state = await read('Alex');
    expect(state.pairs[0]!.nudges_today).toEqual(3);
    expect(state.updates.filter(e => e.kind === 'nudge')).toHaveLength(3);
    expect(await write('Bailey', nudge(pair_id))).toEqual(limited);
    expect(await write('Bailey', nudge(pair_id, tomorrow), next)).toEqual(ok);
    expect((await read('Alex', next)).pairs[0]!.nudges_today).toEqual(1);
  });

  it('allows exactly one fixed reply to a received nudge from this or the previous day', async () => {
    const pair_id = await active();
    const other = await active('Alex', 'Casey');
    const push = nudge(pair_id);
    expect(await write('Bailey', push)).toEqual(ok);
    const reply = { id: uuid(), action: 'reply', pair_id, day, message: 'Not today', nudge_id: push.id } as const;
    expect(await write('Alex', { ...reply, pair_id: other })).toEqual(conflict);
    expect(await write('Bailey', reply)).toEqual(denied);
    expect(await write('Alex', reply, next + 86_400_000)).toMatchObject({ error: 'stale_day' });
    expect(await write('Alex', reply, next)).toEqual(ok);
    expect(await write('Alex', reply, next + 86_400_000)).toEqual(ok);
    expect(await write('Alex', { ...reply, id: uuid(), message: 'On it' }, next)).toEqual(conflict);
    expect((await read('Alex', next)).updates[0]).toMatchObject({ id: push.id, message: 'You got this', reply: 'Not today' });
    expect((await read('Bailey', next)).updates).toMatchObject([{ kind: 'reply', message: 'Not today' }]);
    expect(await env.DB.prepare('SELECT 1 FROM sessions').first()).toBeNull();
    expect(await env.DB.prepare('SELECT 1 FROM notification_log').first()).toBeNull();
  });

  it('does not restore a pairing, pending invitation or messages when a restriction is lifted', async () => {
    const pair_id = await active();
    const reverse = request('Alex');
    expect(await write('Bailey', reverse)).toEqual(ok);
    const push = nudge(pair_id);
    expect(await write('Bailey', push)).toEqual(ok);
    expect(await write('Alex', { id: uuid(), action: 'ask', day, pair_id })).toEqual(ok);
    await env.DB.prepare("INSERT INTO group_sharing_restrictions VALUES ('Bailey',0,'other',0)").run();
    await env.DB.prepare('UPDATE group_sharing_restrictions SET active=1').run();
    await env.DB.prepare('UPDATE group_sharing_restrictions SET active=0').run();
    expect(await write('Alex', { action: 'reply', pair_id, id: uuid(), day, nudge_id: push.id, message: 'On it' }))
      .toEqual(denied);
    expect(await read('Alex')).toMatchObject({ updates: [], pairs: [] });
    expect(await read('Bailey')).toMatchObject({ updates: [], pairs: [] });
    expect(await write('Alex', { id: uuid(), action: 'accept', pair_id: reverse.id })).toEqual(conflict);
    expect(await write('Alex', { id: uuid(), action: 'ask', day, pair_id })).toEqual(denied);
  });

  it('rolls back the message and UUID receipt when its feed event cannot commit', async () => {
    const pair_id = await active();
    const push = nudge(pair_id);
    await env.DB.exec("CREATE TRIGGER fail_event BEFORE INSERT ON buddy_events BEGIN SELECT RAISE(ABORT,'event failed'); END;");
    await expect(write('Bailey', push)).rejects.toThrow();
    expect(await env.DB.prepare('SELECT 1 FROM buddy_nudges').first()).toBeNull();
    await env.DB.exec('DROP TRIGGER fail_event');
    expect(await write('Bailey', push)).toEqual(ok);
    expect((await read('Alex')).updates.filter(e => e.kind === 'nudge')).toHaveLength(1);
  });
});
