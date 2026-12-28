import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { exportPKCS8, generateKeyPair } from 'jose';
import { resetApnsProviderTokenForTests, type ApnsConfig } from '../src/apns';
import { issueAppJwt } from '../src/auth';
import { buddyHours, DEFAULT_BUDDY_SETTINGS, type BuddyAction, type BuddyState } from '../src/buddies';
import { deliverBuddyUpdates, exportUserData, readBuddies, runBuddyCron, writeBuddy } from '../src/db';
import { registerPushToken } from '../src/services/pushNotifications';

const db = env.DB;
const pair_id = crypto.randomUUID();
const id = () => crypto.randomUUID();
const now = Date.parse('2026-12-16T16:00:00Z'); // 8 AM Wednesday for member, 1 AM Thursday for buddy
const hour = 3600000;
const day = '2026-12-16';
const yesterday = '2026-12-15';
const settings = DEFAULT_BUDDY_SETTINGS;
const calls: string[] = [];
let config: ApnsConfig;

beforeAll(async () => {
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
  const keys = await generateKeyPair('ES256', { extractable: true });
  config = { teamId: 'EXAMPLE123', keyId: 'EXAMPLE456', topic: 'test.example', privateKey: await exportPKCS8(keys.privateKey) };
  await db.batch([
    db.prepare(`INSERT INTO users(id,apple_sub,display_name,created_at,timezone) VALUES
      ('member','m','Secret member',1,'America/Los_Angeles'),('buddy','b','Secret buddy',1,'Asia/Tokyo')`),
    db.prepare(`INSERT INTO plans(id,user_id,name,meta,created_at,updated_at)
      VALUES ('plan','member','Private',?1,0,0)`).bind(JSON.stringify({ schedule: { week: { tue: 'w', wed: 'w' } } })),
    db.prepare("INSERT INTO workouts(id,plan_id,name,order_index,created_at,updated_at) VALUES ('w','plan','Private lift',0,0,0)"),
    db.prepare(`INSERT INTO buddy_pairs(id,member_id,buddy_id,status,created_at,updated_at,accepted_at)
      VALUES (?1,'member','buddy','active',1,2,2)`).bind(pair_id),
  ]);
  await registerPushToken(db, 'buddy', 'device', 'a'.repeat(64), 'sandbox', now);
});
beforeEach(() => {
  resetApnsProviderTokenForTests();
  calls.length = 0;
});

function deps(at = now) {
  return { now: at, config, fetcher: async (_url: string, options: RequestInit) => {
    calls.push(String(options.body));
    return new Response(null, { status: 200 });
  } };
}
async function write(user: string, action: BuddyAction, at: number) {
  expect(await writeBuddy(db, user, action, at, true)).toEqual({ ok: true });
}
const kinds = async (at = now) => (await readBuddies(db, 'buddy', at)).updates.map(e => e.kind);

describe('buddy updates', () => {
  it('combines a miss with today once, waits through recipient quiet hours and omits personal data', async () => {
    await runBuddyCron(db, deps(now - hour));
    expect(await kinds()).toEqual([]);
    await runBuddyCron(db, deps());
    await runBuddyCron(db, deps());
    expect(await kinds()).toEqual(['missed_upcoming']);
    expect(calls).toHaveLength(0);
    await runBuddyCron(db, deps(now + 6 * hour));
    await runBuddyCron(db, deps(now + 7 * hour));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('buddy update');
    const payload = JSON.parse(calls[0]!);
    expect(payload).toEqual({
      aps: { alert: { title: 'Très Fort · Buddies', body: 'You have a new buddy update.' },
        sound: 'default', category: 'BUDDY_ENCOURAGE' },
      buddy_event: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(JSON.stringify(payload.aps)).not.toMatch(/Secret|Private|missed|2026/);
    expect(calls[0]).not.toContain(pair_id);
  });

  it('routes a fixed encouragement to the member and a reply to the buddy without exposing either message', async () => {
    await registerPushToken(db, 'member', 'phone', 'b'.repeat(64), 'sandbox', now);
    const nudge_id = '00000000-0000-4000-8000-000000000002';
    await write('buddy', { id: nudge_id, action: 'nudge', pair_id, day, message: 'Want company?' }, now);
    await deliverBuddyUpdates(db, deps(), nudge_id);
    expect(calls.map(body => JSON.parse(body))).toEqual([{
      aps: { alert: { title: 'Très Fort · Buddies', body: 'A buddy sent you encouragement.' },
        sound: 'default', category: 'BUDDY_REPLY' },
      // Same fixed event as the iPhone notification tests.
      buddy_event: '3c7df49cba6d3bf2fe8f830f60396ae6f2fd1008f51a715aa6efc2e1fdf6df29',
    }]);
    const reply = id();
    await write('member', { id: reply, action: 'reply', pair_id, day, nudge_id, message: 'On it' }, now + 1);
    await deliverBuddyUpdates(db, deps(now + 6 * hour), reply);
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[1]!)).toMatchObject({ aps: { category: 'BUDDY_OPEN' } });
    expect(calls[1]).not.toContain('On it');
    expect(calls[1]).not.toContain(reply);
  });

  it('offers encouragement after quiet hours if it is still the requested day for the member', async () => {
    const ask = id();
    await write('member', { id: ask, action: 'ask', pair_id, day }, now);
    await deliverBuddyUpdates(db, deps(), ask);
    expect(calls).toHaveLength(0);
    await deliverBuddyUpdates(db, deps(now + 6 * hour));
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!).aps.category).toBe('BUDDY_ENCOURAGE');
  });

  it('keeps an ask in history but drops its push when the member finishes during quiet hours', async () => {
    const ask = id();
    await write('member', { id: ask, action: 'ask', pair_id, day }, now);
    await deliverBuddyUpdates(db, deps(), ask);
    await db.prepare(`INSERT INTO activities(id,user_id,date,type,title,logged_at,source)
      VALUES ('done','member',?1,'yoga','Private',?2,'ios')`).bind(day, now + hour).run();
    await deliverBuddyUpdates(db, deps(now + 6 * hour));
    expect(calls).toHaveLength(0);
    expect(await kinds(now + 6 * hour)).toEqual(['ask']);
  });

  it.each([true, false])('only a nudge following the ask answers it (sent before ask: %s)', async before => {
    const ask = id();
    const encourage = () => write('buddy', { id: id(), action: 'nudge', pair_id, day, message: 'You got this' }, now);
    if (before) await encourage();
    await write('member', { id: ask, action: 'ask', pair_id, day }, now);
    await deliverBuddyUpdates(db, deps(), ask);
    if (!before) await encourage();
    await deliverBuddyUpdates(db, deps(now + 6 * hour), ask);
    expect(calls).toHaveLength(before ? 1 : 0);
    expect((await readBuddies(db, 'buddy', now + 6 * hour)).pairs[0]?.asked_today).toBe(before);
    expect(await kinds(now + 6 * hour)).toEqual(['ask']);
  });

  it('suppresses only the exact nudge answered in the app during quiet hours', async () => {
    const early = now - 2 * hour; // 6 AM for the member
    await registerPushToken(db, 'member', 'phone', 'b'.repeat(64), 'sandbox', early);
    const answered = id(), unanswered = id();
    await write('buddy', { id: answered, action: 'nudge', pair_id, day, message: 'Want company?' }, early);
    await write('buddy', { id: unanswered, action: 'nudge', pair_id, day, message: 'You got this' }, early + 1);
    await deliverBuddyUpdates(db, deps(early + 2));
    expect(calls).toHaveLength(0);
    await write('member', { id: id(), action: 'reply', pair_id, nudge_id: answered, day, message: 'On it' }, early + 3);
    await deliverBuddyUpdates(db, deps(), answered);
    expect(calls).toHaveLength(0);
    await deliverBuddyUpdates(db, deps());
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!).aps.category).toBe('BUDDY_REPLY');
    expect((await readBuddies(db, 'member', now)).updates).toMatchObject([
      { id: unanswered, reply: null }, { id: answered, reply: 'On it' },
    ]);
  });

  it('keeps a late ask in the feed without sending unusable buttons the next day', async () => {
    await db.prepare("UPDATE users SET timezone='America/Los_Angeles' WHERE id='buddy'").run();
    const ask = id();
    const evening = now + 14 * hour;
    await write('member', { id: ask, action: 'ask', pair_id, day }, evening);
    await deliverBuddyUpdates(db, deps(evening), ask);
    await deliverBuddyUpdates(db, deps(now + 23 * hour));
    expect(calls).toHaveLength(0);
    expect(await kinds(now + 23 * hour)).toContain('ask');
  });

  it('makes the alert available in the app when external delivery is off and never sends a backlog', async () => {
    await runBuddyCron(db, { config: null, now });
    expect(await kinds()).toEqual(['missed_upcoming']);
    await deliverBuddyUpdates(db, deps(now + 6 * hour));
    expect(calls).toHaveLength(0);
  });

  it('uses the requested local hour and respects independent preferences', async () => {
    const ten = { ...settings, hour: 10, missed: false };
    const off = { ...settings, upcoming: false };
    await write('member', { id: id(), action: 'settings', pair_id, expected: settings, settings: ten }, now - 1);
    await runBuddyCron(db, deps());
    expect(await kinds()).toEqual([]);
    await runBuddyCron(db, deps(now + 2 * hour));
    expect(await kinds()).toEqual(['upcoming']);
    await write('member', { id: id(), action: 'settings', pair_id, expected: ten, settings: off }, now + 3 * hour);
    await write('member', { id: id(), action: 'settings', pair_id, expected: off, settings }, now + 4 * hour);
    await deliverBuddyUpdates(db, deps(now + 6 * hour));
    expect(await kinds()).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('catches up when the chosen hour’s check never ran, once and only for a short while', async () => {
    await runBuddyCron(db, { config: null, now: now + hour });
    await runBuddyCron(db, { config: null, now: now + 2 * hour });
    expect(await kinds(now + 2 * hour)).toEqual(['missed_upcoming']);
    await db.prepare('DELETE FROM buddy_events').run();
    for (let late = 3; late < 16; late++) await runBuddyCron(db, { config: null, now: now + late * hour });
    expect(await kinds(now + 3 * hour)).toEqual([]);
  });

  it('sends at the next hour when daylight saving removes the chosen one', async () => {
    await db.batch([
      db.prepare('UPDATE buddy_pairs SET hour=2 WHERE id=?1').bind(pair_id),
      db.prepare("UPDATE plans SET meta=?1 WHERE id='plan'").bind(JSON.stringify({ schedule: { week: { sat: 'w' } } })),
    ]);
    // 2 AM on March 14, 2027 does not exist in Los Angeles.
    const one = Date.parse('2027-03-14T09:00:00Z');
    await runBuddyCron(db, { config: null, now: one });
    expect(await kinds(one)).toEqual([]);
    await runBuddyCron(db, { config: null, now: one + hour });
    expect(await kinds(one + hour)).toEqual(['missed']);
  });

  it('reaches a buddy in the same time zone from the latest hour on offer, but not from the next one', async () => {
    expect(buddyHours(8).at(-1)).toBe(20);
    expect(buddyHours(22).slice(-2)).toEqual([20, 22]);
    await db.prepare("UPDATE users SET timezone='America/Los_Angeles' WHERE id='buddy'").run();
    for (const [chosen, pushes] of [[20, 1], [21, 0]] as const) {
      calls.length = 0;
      await db.batch([
        db.prepare('DELETE FROM buddy_events'),
        db.prepare('DELETE FROM notification_log'),
        db.prepare('UPDATE buddy_pairs SET hour=?2 WHERE id=?1').bind(pair_id, chosen),
      ]);
      for (let at = 0; at <= 24; at++) await runBuddyCron(db, deps(now + at * hour));
      expect(calls).toHaveLength(pushes);
    }
  });

  it('does not report an earlier miss after alerts are turned on past the chosen hour', async () => {
    const off = { ...settings, missed: false, upcoming: false };
    await write('member', { id: id(), action: 'settings', pair_id, expected: settings, settings: off }, now - hour);
    await runBuddyCron(db, { config: null, now });
    await write('member', { id: id(), action: 'settings', pair_id, expected: off, settings }, now + hour / 2);
    await runBuddyCron(db, { config: null, now: now + hour });
    await runBuddyCron(db, { config: null, now: now + 2 * hour });
    expect(await kinds(now + 2 * hour)).toEqual([]);
  });

  it('withdraws an outdated miss after a private import while delivery was quiet', async () => {
    await runBuddyCron(db, deps());
    await db.prepare(`INSERT INTO external_activities
      (id,user_id,source,external_id,date,kind,name,synced_at,start_date_utc_ms,elapsed_time_sec)
      VALUES ('e','member','garmin','e',?1,'ride','Hidden',?2,?3,1800)`)
      .bind(yesterday, now + 1, now - 24 * hour).run();
    expect(await kinds(now + hour)).toEqual([]);
    await deliverBuddyUpdates(db, deps(now + 6 * hour));
    expect(calls).toHaveLength(0);
  });

  it('says skipped for Not today and exports only the author’s own messages', async () => {
    const nudge_id = id();
    await write('buddy', { id: nudge_id, action: 'nudge', pair_id, day: yesterday, message: 'Want company?' }, now - 23 * hour);
    await write('member', { id: id(), action: 'reply', pair_id, day: yesterday, nudge_id, message: 'Not today' }, now - 22 * hour);
    await runBuddyCron(db, deps());
    expect(await kinds()).toEqual(['skipped', 'reply']);
    expect((await readBuddies(db, 'buddy', now)).pairs[0]?.calendar?.yesterday.status).toBe('skipped');
    const exported = (await exportUserData(db, 'member'))?.buddies;
    expect(exported).toMatchObject({ sent: [{ message: 'Not today' }] });
    expect(JSON.stringify(exported)).not.toMatch(/Want company|Secret buddy/);
  });

  it.each([true, false])('sends one finish with ordinary finish alerts off only when encouraged beforehand (%s)', async before => {
    await write('buddy', { id: id(), action: 'nudge', pair_id, day, message: 'Go do it today' }, now + (before ? -1 : 1));
    await db.prepare(`INSERT INTO activities(id,user_id,date,type,title,logged_at,source)
      VALUES ('a','member',?1,'yoga','Secret class',?2,'ios')`).bind(day, now).run();
    // Past the morning check and its catch-up, so only the finish can send.
    await runBuddyCron(db, deps(now + 3 * hour));
    await runBuddyCron(db, deps(now + 6 * hour));
    expect(await kinds(now + 6 * hour)).toEqual(before ? ['finished'] : []);
    expect(calls).toHaveLength(before ? 1 : 0);
  });

  it('corrects a queued miss when a reply arrives after the morning check', async () => {
    const nudge_id = id();
    await write('buddy', { id: nudge_id, action: 'nudge', pair_id, day: yesterday, message: 'You got this' }, now - 23 * hour);
    await runBuddyCron(db, deps());
    expect(await kinds()).toEqual(['missed_upcoming']);
    await write('member', { id: id(), action: 'reply', pair_id, day: yesterday, nudge_id, message: 'Not today' }, now + hour);
    expect(await kinds(now + hour)).toEqual(['reply', 'skipped']);
    await deliverBuddyUpdates(db, deps(now + 6 * hour));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('replied');
  });

  it.each([false, true])('requires continuous finish consent, independent of other edits (interrupted=%s)', async interrupted => {
    const enabled = { ...settings, finished: true };
    const edited = { ...enabled, names: false, hour: 10, upcoming: false };
    await write('member', { id: id(), action: 'settings', pair_id, expected: settings, settings: enabled }, now - hour);
    await db.prepare(`INSERT INTO activities(id,user_id,date,type,title,logged_at,source)
      VALUES ('done','member',?1,'yoga','Private',?2,'ios')`).bind(day, now).run();
    if (interrupted) {
      await write('member', { id: id(), action: 'settings', pair_id, expected: enabled, settings }, now + 1);
    }
    await write('member', { id: id(), action: 'settings', pair_id, expected: interrupted ? settings : enabled,
      settings: edited }, now + 2);
    await runBuddyCron(db, deps(now + hour));
    expect(await kinds(now + hour)).toEqual(interrupted ? [] : ['finished']);
    await runBuddyCron(db, deps(now + 6 * hour));
    expect(calls).toHaveLength(interrupted ? 0 : 1);
  });

  it('does not treat a nudge after completion as consent to keep a withdrawn finish', async () => {
    const enabled = { ...settings, finished: true };
    await write('member', { id: id(), action: 'settings', pair_id, expected: settings, settings: enabled }, now - hour);
    await db.prepare(`INSERT INTO activities(id,user_id,date,type,title,logged_at,source)
      VALUES ('a','member',?1,'yoga','Secret class',?2,'ios')`).bind(day, now).run();
    await write('buddy', { id: id(), action: 'nudge', pair_id, day, message: 'You got this' }, now + 1);
    // Past the morning check and its catch-up.
    await runBuddyCron(db, deps(now + 3 * hour));
    expect(await kinds(now + 3 * hour)).toEqual(['finished']);
    await write('member', { id: id(), action: 'settings', pair_id, expected: enabled, settings }, now + 3 * hour + 1);
    expect(await kinds(now + 4 * hour)).toEqual([]);
    await deliverBuddyUpdates(db, deps(now + 6 * hour));
    expect(calls).toHaveLength(0);
  });

  it('delivers an enabled finish that crossed the midnight cron boundary', async () => {
    const midnight = now - 8 * hour;
    await write('member', { id: id(), action: 'settings', pair_id, expected: settings, settings: { ...settings, finished: true } }, midnight - hour);
    await db.prepare(`INSERT INTO activities(id,user_id,date,type,title,logged_at,source)
      VALUES ('a','member',?1,'yoga','Secret class',?2,'ios')`).bind(yesterday, midnight - 1000).run();
    await runBuddyCron(db, deps(midnight));
    expect(await kinds(midnight)).toEqual(['finished']);
    expect(calls).toHaveLength(1);
  });

  it('rechecks a manual request after the pair ends', async () => {
    const event = id();
    await write('member', { id: event, action: 'ask', pair_id, day }, now);
    await deliverBuddyUpdates(db, deps(), event);
    await write('buddy', { id: id(), action: 'end', pair_id }, now + hour);
    await deliverBuddyUpdates(db, deps(now + 6 * hour), event);
    expect(calls).toHaveLength(0);
    expect(await kinds()).toEqual([]);
  });

  it('keeps three private connections independent, including replies and ending one connection', async () => {
    await db.prepare(`INSERT INTO users(id,apple_sub,display_name,created_at,timezone) VALUES
      ('a','apple-a','Alex',1,'UTC'),('b','apple-b','Blair',1,'UTC'),('c','apple-c','Casey',1,'UTC')`).run();
    async function request(user: string, body?: object, path = '', account = user) {
      const jwt = await issueAppJwt(user, 'test-secret', { client: 'web' });
      return SELF.fetch('https://tres-fort.test/api/buddies' + path, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { Authorization: 'Bearer ' + jwt, 'Content-Type': 'application/json', 'X-TresFort-Account': account },
      });
    }
    async function state(user: string) {
      return (await request(user)).json<BuddyState>();
    }
    async function post(user: string, action: BuddyAction) {
      expect(await (await request(user, action)).json()).toEqual({ ok: true });
    }
    async function pair(from: string, to: string, name: string) {
      await post(to, { id: id(), action: 'invite' });
      const { code } = (await state(to)).invite!;
      expect(JSON.stringify(await exportUserData(db, to))).not.toContain(code);
      const preview = await request(from, { code }, '/preview');
      expect(preview.headers.get('cache-control')).toBe('no-store');
      expect(await preview.json()).toEqual({ name });
      expect((await request(from, { code, settings }, '/preview')).status).toBe(400);
      expect((await request(from, { code }, '/preview', to)).status).toBe(409);
      const connection = id();
      await post(from, { id: connection, action: 'connect', code, settings });
      expect((await request(from, { code }, '/preview')).status).toBe(404);
      await post(to, { id: id(), action: 'confirm', pair_id: connection, settings });
      return connection;
    }
    const ab = await pair('a', 'b', 'Blair');
    const ac = await pair('a', 'c', 'Casey');
    expect(JSON.stringify(await state('b'))).not.toContain('Casey');
    expect(JSON.stringify(await state('c'))).not.toContain('Blair');
    const bc = await pair('b', 'c', 'Casey');
    const links = async (user: string) => {
      const { pairs, candidates } = await state(user);
      expect(candidates).toEqual([]);
      return pairs.map(p => p.connection_id).sort();
    };
    expect(await links('a')).toEqual([ab, ab, ac, ac].sort());
    expect(await links('b')).toEqual([ab, ab, bc, bc].sort());
    expect(await links('c')).toEqual([ac, ac, bc, bc].sort());
    const nudge = id();
    const today = (await state('a')).pairs.find(p => p.id === ab)!.calendar!.date;
    await post('b', { id: nudge, action: 'nudge', pair_id: ab, day: today, message: 'You got this' });
    expect((await state('a')).updates.some(event => event.id === nudge)).toBe(true);
    await post('a', { id: id(), action: 'reply', pair_id: ab, day: today, nudge_id: nudge, message: 'On it' });
    expect((await state('b')).updates.some(event => event.kind === 'reply')).toBe(true);
    expect(JSON.stringify(await state('c'))).not.toMatch(new RegExp([ab, nudge, 'You got this', 'On it'].join('|')));
    await post('a', { id: id(), action: 'end', pair_id: ab });
    expect(await links('a')).toEqual([ac, ac]);
    expect(await links('b')).toEqual([bc, bc]);
    expect(await links('c')).toEqual([ac, ac, bc, bc].sort());
    expect(await db.prepare("SELECT COUNT(*) AS n FROM group_members WHERE user_id IN ('a','b','c')").first('n')).toBe(0);
  });

  it('rejects free text, unrecognized fields and a stale account at the HTTP boundary', async () => {
    const jwt = await issueAppJwt('buddy', 'test-secret', { client: 'web' });
    const url = 'https://tres-fort.test/api/buddies';
    const headers = { Authorization: 'Bearer ' + jwt, 'Content-Type': 'application/json' };
    const nudge = { id: id(), action: 'nudge', pair_id, message: 'On it', day };
    for (const payload of [nudge, { ...nudge, message: 'You got this', sender_id: 'other' },
      { id: id(), action: 'settings', pair_id, expected: settings, settings: { ...settings, hour: 24 } }]) {
      const response = await SELF.fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
      expect(response.status).toBe(400);
    }
    const stale = await SELF.fetch(url, { method: 'POST', headers: { ...headers, 'X-TresFort-Account': 'other' },
      body: JSON.stringify({ id: id(), action: 'end', pair_id }) });
    expect(stale.status).toBe(409);
    const response = await SELF.fetch(url, { headers });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ pairs: [{ id: pair_id }], updates: [] });
  });
});
