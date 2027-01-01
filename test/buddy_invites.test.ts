import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_BUDDY_SETTINGS as settings, isBuddyAction, type BuddyAction } from '../src/buddies';
import { previewBuddyInvite, readBuddies, writeBuddy } from '../src/services/buddies';

const now = Date.parse('2026-12-16T16:00Z');
const day = 86_400_000;
const life = 7 * day;
const uuid = () => crypto.randomUUID();
const ok = { ok: true };
const unavailable = { error: 'unavailable', status: 404 };
const full = { error: 'buddy_limit', status: 409 };
const conflict = { error: 'conflict', status: 409 };
const write = (who: string, action: BuddyAction, at = now) => writeBuddy(env.DB, who, action, at, true);
const read = (who: string, at = now) => readBuddies(env.DB, who, at);
const preview = (who: string, code: string, at = now) => previewBuddyInvite(env.DB, who, code, at);
const connect = (code: string) => ({ id: uuid(), action: 'connect', code, settings: { ...settings, names: false } } as const);
const confirm = (pair_id: string) => ({ id: uuid(), action: 'confirm', pair_id, settings: { ...settings, finished: true } } as const);

beforeAll(async () => {
  const db = env.DB;
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
  await db.batch([
    ...['a', 'b', 'c', 'd', 'e', 'f'].map(id => db.prepare(
      `INSERT INTO users(id,apple_sub,display_name,email,timezone,created_at) VALUES (?1,?1,?2,?3,'UTC',0)`)
      .bind(id, 'Name ' + id, id + '@example.invalid')),
    db.prepare(`INSERT INTO plans(id,user_id,name,meta,created_at,updated_at) VALUES ('p','a','Private',?1,0,0)`)
      .bind(JSON.stringify({ schedule: { week: { wed: 'w' } } })),
    db.prepare(`INSERT INTO workouts(id,plan_id,name,order_index,created_at,updated_at) VALUES ('w','p','Hill run',0,0,0)`),
  ]);
});

async function invite(owner = 'b', at = now) {
  const id = uuid();
  expect(await write(owner, { id, action: 'invite' }, at)).toEqual(ok);
  const result = (await read(owner, at)).invite!;
  expect(result).toEqual({ id, code: expect.stringMatching(/^[0-9A-F]{16}$/), expires_at: at + life });
  return result;
}

async function request(from = 'a', to = 'b') {
  const action = connect((await invite(to)).code);
  expect(await write(from, action)).toEqual(ok);
  return action.id;
}

async function sharedGroup() {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO groups(id,name,created_by,created_at) VALUES ('g','Club','a',0)"),
    env.DB.prepare(`INSERT INTO group_members(group_id,user_id,display_name,joined_at) VALUES
      ('g','a','Nickname',0),('g','b',NULL,0),('g','e',NULL,0)`),
  ]);
}

describe('one-use buddy invitations', () => {
  it('distinguishes unnamed and same-name buddies on requests, both active directions and updates', async () => {
    await env.DB.prepare("UPDATE users SET display_name=NULL WHERE id IN ('b','c')").run();
    const first = await request('b', 'a');
    const second = await request('c', 'a');
    const tags = [first, second].map(id => '#' + id.slice(0, 6).toUpperCase());
    const pending = await read('a');
    expect(pending.pairs.map(p => p.name).sort()).toEqual(tags.map(t => 'Member ' + t).sort());
    expect(pending.updates.map(e => e.name).sort()).toEqual(tags.map(t => 'Member ' + t).sort());
    await env.DB.prepare("UPDATE users SET display_name='Sam' WHERE id IN ('b','c')").run();
    expect(await write('a', confirm(first))).toEqual(ok);
    expect(await write('a', confirm(second))).toEqual(ok);
    const active = await read('a');
    expect(active.pairs.map(p => p.name).sort()).toEqual(tags.flatMap(t => ['Sam ' + t, 'Sam ' + t]).sort());
    expect((await read('b')).pairs.map(p => p.name)).toEqual(['Name a', 'Name a']);
  });

  it('accepts only the closed payloads and requires explicit settings from each participant', () => {
    const id = uuid(), code = '0123456789ABCDEF';
    expect(isBuddyAction({ id, action: 'invite', buddy_id: 'a' })).toBe(false);
    expect(isBuddyAction({ id, action: 'revoke_invite', invite_id: code })).toBe(false);
    expect(isBuddyAction({ id, action: 'connect', code })).toBe(false);
    expect(isBuddyAction({ ...connect(code), owner_id: 'b' })).toBe(false);
    expect(isBuddyAction({ id, action: 'confirm', pair_id: uuid() })).toBe(false);
    expect(isBuddyAction({ ...confirm(uuid()), settings: { ...settings, hour: 24 } })).toBe(false);
    for (const bad of ['', 'short', code.toLowerCase(), code + '0', code.slice(1) + 'G']) {
      expect(isBuddyAction(connect(bad))).toBe(false);
    }
  });

  it('limits preview to a filtered display name, exposes the live code only to its owner and expires after 7 days', async () => {
    const { code } = await invite();
    expect(await preview('b', code)).toBeNull();
    expect(await preview('a', code)).toEqual({ name: 'Name b' });
    expect(await write('b', connect(code))).toEqual(unavailable);
    expect(await read('a')).toEqual({ invite: null, candidates: [], pairs: [], updates: [] });
    await env.DB.prepare("UPDATE users SET display_name='fuck' WHERE id='b'").run();
    expect(await preview('c', code, now + life - 1)).toEqual({ name: 'Member' });
    expect(await preview('a', code, now + life)).toBeNull();
    expect((await read('b', now + life)).invite).toBeNull();
    expect(await write('a', connect(code), now + life)).toEqual(unavailable);
  });

  it('rotates and revokes without reviving a previous code on an exact retry', async () => {
    const issue = { id: uuid(), action: 'invite' } as const;
    expect(await Promise.all([write('b', issue), write('b', issue)])).toEqual([ok, ok]);
    const first = (await read('b')).invite!;
    const second = await invite();
    expect(first.code).not.toBe(second.code);
    expect(await write('b', issue)).toEqual(ok);
    expect(await write('a', issue)).toEqual(conflict);
    expect(await write('a', connect(first.code))).toEqual(unavailable);
    const revoke = { id: uuid(), action: 'revoke_invite', invite_id: second.id } as const;
    expect(await write('b', { ...revoke, invite_id: first.id })).toEqual(unavailable);
    expect(await write('a', revoke)).toEqual(unavailable);
    expect((await read('b')).invite).toEqual(second);
    expect(await write('b', revoke)).toEqual(ok);
    expect(await write('a', connect(second.code))).toEqual(unavailable);
    const third = await invite();
    expect(await write('b', revoke)).toEqual(ok);
    expect(await write('b', { ...revoke, invite_id: third.id })).toEqual(conflict);
    expect(await write('b', { id: revoke.id, action: 'invite' })).toEqual(conflict);
    expect(await write('a', { ...connect(third.code), id: first.id })).toEqual(conflict);
    expect((await read('b')).invite).toEqual(third);
  });

  it('admits one concurrent holder, never grants group membership and preserves exact connect receipts', async () => {
    const { code } = await invite();
    const a = connect(code), c = connect(code);
    const results = await Promise.all([write('a', a), write('c', c)]);
    expect(results).toContainEqual(ok);
    expect(results).toContainEqual(unavailable);
    const [who, action] = 'ok' in results[0]! ? ['a', a] as const : ['c', c] as const;
    expect(await write(who, action)).toEqual(ok);
    expect(await write(who, { ...action, settings })).toEqual(conflict);
    expect(await write(who, { id: action.id, action: 'invite' })).toEqual(conflict);
    expect((await read('b')).invite).toBeNull();
    expect(await preview('d', code)).toBeNull();
    expect(await env.DB.prepare('SELECT 1 FROM buddy_invites WHERE code IS NOT NULL').first()).toBeNull();
    expect(await env.DB.prepare('SELECT 1 FROM group_members').first()).toBeNull();
    const pending = await read('b');
    expect(pending.pairs).toHaveLength(1);
    expect(pending.pairs[0]).toMatchObject({ id: action.id, connection_id: action.id,
      status: 'pending', role: 'buddy', name: 'Name ' + who, calendar: null });
    expect(pending.updates).toMatchObject([{ kind: 'request', name: 'Name ' + who }]);
    expect(JSON.stringify(pending)).not.toContain(code);
    expect(JSON.stringify(pending)).not.toMatch(/Hill run|example.invalid/);
  });

  it('rolls back code consumption and both directions if their event cannot commit', async () => {
    const { code } = await invite();
    const join = connect(code), accept = confirm(join.id);
    const fail = () => env.DB.exec("CREATE TRIGGER fail_buddy BEFORE INSERT ON buddy_events BEGIN SELECT RAISE(ABORT,'fail'); END;");
    await fail();
    await expect(write('a', join)).rejects.toThrow();
    expect((await read('b')).invite?.code).toBe(code);
    expect((await read('a')).pairs).toEqual([]);
    await env.DB.exec('DROP TRIGGER fail_buddy');
    expect(await write('a', join)).toEqual(ok);
    await fail();
    await expect(write('b', accept)).rejects.toThrow();
    expect((await read('a')).pairs).toMatchObject([{ status: 'pending', calendar: null }]);
    await env.DB.exec('DROP TRIGGER fail_buddy');
    expect(await write('b', accept)).toEqual(ok);
  });

  it('a concurrent revoke or connect wins exclusively, with no second use', async () => {
    const { code, id } = await invite();
    const [revocation, creation] = await Promise.all([
      write('b', { id: uuid(), action: 'revoke_invite', invite_id: id }),
      write('a', connect(code)),
    ]);
    expect([revocation, creation]).toContainEqual(ok);
    expect([revocation, creation]).toContainEqual(unavailable);
    expect((await read('b')).pairs).toHaveLength('ok' in creation ? 1 : 0);
    expect(await write('c', connect(code))).toEqual(unavailable);
  });
});

describe('mutual support', () => {
  it('requires the owner’s separate consent, keeps independent sharing and emits one acceptance', async () => {
    const pair_id = await request();
    expect(await write('b', { id: uuid(), action: 'accept', pair_id })).toEqual(unavailable);
    expect(await write('a', confirm(pair_id))).toEqual(unavailable);
    expect(await write('c', confirm(pair_id))).toEqual(unavailable);
    expect((await read('a')).pairs).toMatchObject([{ status: 'pending', role: 'member', calendar: null }]);
    const accept = confirm(pair_id);
    const at = now + 1000;
    expect(await Promise.all([write('b', accept, at), write('b', accept, at)])).toEqual([ok, ok]);
    expect(await write('b', confirm(pair_id), at)).toEqual(conflict);
    const mine = await read('a', at), theirs = await read('b', at);
    expect(mine.pairs).toMatchObject([
      { id: pair_id, connection_id: pair_id, role: 'member', settings: { names: false },
        calendar: { today: { status: 'planned', name: 'Hill run' } } },
      { id: accept.id, connection_id: pair_id, role: 'buddy', settings: accept.settings },
    ]);
    expect(theirs.pairs).toMatchObject([
      { id: pair_id, connection_id: pair_id, role: 'buddy', calendar: { today: { status: 'planned', name: null } } },
      { id: accept.id, connection_id: pair_id, role: 'member', settings: accept.settings },
    ]);
    expect(mine.updates).toMatchObject([{ kind: 'accepted', pair_id, name: 'Name b' }]);
    expect(theirs.updates).toEqual([]);
    expect(await env.DB.prepare('SELECT count(*) AS n FROM buddy_pairs WHERE accepted_at=?1').bind(at).first('n')).toBe(2);
    expect(await write('a', { id: uuid(), action: 'settings', pair_id: accept.id,
      expected: accept.settings, settings }, at)).toEqual(unavailable);
  });

  it.each(['a', 'b'])('lets %s end both directions, silences old messages and prevents a stale confirmation', async who => {
    const pair_id = await request(), accept = confirm(pair_id);
    expect(await write('b', accept)).toEqual(ok);
    const nudge = { id: uuid(), action: 'nudge', pair_id, day: '2026-12-16', message: 'You got this' } as const;
    expect(await write('b', nudge)).toEqual(ok);
    expect(await write('a', { ...nudge, id: uuid(), pair_id: accept.id })).toEqual(ok);
    const end = { id: uuid(), action: 'end', pair_id: who === 'a' ? pair_id : accept.id } as const;
    expect(await write(who, end)).toEqual(ok);
    expect(await write(who, end)).toEqual(ok);
    expect(await write('b', accept)).toEqual(ok);
    expect((await read(who)).updates).toEqual([]);
    await env.DB.prepare("UPDATE users SET display_name='Private name' WHERE id=?1").bind(who).run();
    const other = await read(who === 'a' ? 'b' : 'a');
    expect(other.updates).toMatchObject([{ kind: 'ended', name: 'Member' }]);
    expect(other.pairs).toEqual([]);
    expect(await write('b', { ...nudge, id: uuid() })).toEqual(unavailable);
    expect(await write('a', { ...nudge, id: uuid(), pair_id: accept.id })).toEqual(unavailable);
  });

  it('retains direct requests after group departure but never mixes live mutual and one-way requests', async () => {
    await sharedGroup();
    const pair_id = await request();
    expect((await read('b')).candidates.map(c => c.id)).not.toContain('a');
    expect((await read('b')).pairs[0]?.name).toBe('Name a');
    const legacy = { id: uuid(), action: 'request', buddy_id: 'a', settings } as const;
    expect(await write('b', legacy)).toEqual(unavailable);
    expect(await write('b', { id: uuid(), action: 'accept', pair_id })).toEqual(unavailable);
    await expect(env.DB.prepare("UPDATE buddy_pairs SET status='active',accepted_at=?1 WHERE id=?2")
      .bind(now, pair_id).run()).rejects.toThrow();
    await env.DB.prepare("DELETE FROM group_members WHERE user_id='b'").run();
    expect(await write('b', confirm(pair_id))).toEqual(ok);
    expect(await write('e', legacy)).toEqual(ok);
    expect(await write('a', confirm(legacy.id))).toEqual(unavailable);
    const { code } = await invite('e');
    expect(await write('a', connect(code))).toEqual(conflict);
    expect((await read('e')).invite?.code).toBe(code);
  });

  it('reserves the last slot for just one pending request and enforces the cooldown on a fresh code', async () => {
    await request('a');
    await request('c');
    const previous = await invite('b');
    const other = await invite('e');
    const requests = await Promise.all([write('d', connect(previous.code)), write('b', connect(other.code))]);
    expect(requests.filter(r => 'ok' in r)).toHaveLength(1);
    expect((await read('b')).pairs).toHaveLength(3);
    expect(await write('b', { id: uuid(), action: 'invite' })).toEqual(full);
    const extra = await invite('f');
    expect(await write('b', connect(extra.code))).toEqual(full);
    const pending = (await read('a')).pairs[0]!;
    expect(await write('b', { id: uuid(), action: 'decline', pair_id: pending.id })).toEqual(ok);
    const fresh = await invite('b', now + 1);
    expect(await write('a', connect(fresh.code), now + 2)).toEqual({ status: 429, error: 'daily_limit' });
    expect(await write('a', connect(fresh.code), now + day)).toEqual(ok);
  });

  it('suppresses previews and writes on blocks, restrictions and deletion, and removes both active directions', async () => {
    const pair_id = await request();
    expect(await write('b', confirm(pair_id))).toEqual(ok);
    const { code } = await invite('b');
    await env.DB.prepare("INSERT INTO group_member_blocks(blocker_id,blocked_id,created_at,active) VALUES ('a','b',0,1)").run();
    expect(await preview('a', code)).toBeNull();
    expect(await write('a', connect(code))).toEqual(unavailable);
    await env.DB.prepare("UPDATE group_member_blocks SET active=0").run();
    expect((await read('a')).pairs).toEqual([]);
    await env.DB.prepare("INSERT INTO group_sharing_restrictions VALUES ('b',1,'other',0)").run();
    expect(await preview('c', code)).toBeNull();
    expect(await write('b', { id: uuid(), action: 'invite' })).toEqual(unavailable);
    await env.DB.prepare("UPDATE group_sharing_restrictions SET active=0").run();
    expect(await write('c', connect(code))).toEqual(unavailable);
    const last = await invite();
    await env.DB.prepare("INSERT INTO account_deletion_intents(user_id,idempotency_key_sha256,created_at) VALUES ('b','x',0)").run();
    expect(await preview('c', last.code)).toBeNull();
    expect(await write('c', connect(last.code))).toEqual(unavailable);
    expect(await write('b', { id: uuid(), action: 'revoke_invite', invite_id: last.id })).toEqual(unavailable);
    await env.DB.prepare("DELETE FROM users WHERE id='b'").run();
    expect(await env.DB.prepare('SELECT 1 FROM buddy_invites').first()).toBeNull();
  });
});
