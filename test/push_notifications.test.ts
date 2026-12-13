// Server push (accountability-buddies P0): token registration through the
// REST routes, and the sender with an injected APNs fetcher. No test reaches
// Apple: the sender's fetcher is a stub and the Worker has no APNs key here.
import { env, applyD1Migrations, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { exportPKCS8, generateKeyPair, jwtVerify, type KeyLike } from 'jose';
import { apnsPayload, resetApnsProviderTokenForTests, type ApnsConfig } from '../src/apns';
import { inQuietHours, localHour, registerPushToken, sendPushNotification, MAX_PUSH_TOKENS_PER_USER } from '../src/services/pushNotifications';
import { revokeAppSession } from '../src/services/securityAccess';

const BASE = 'https://tres-fort.test';
const TOKEN_A = 'a'.repeat(64);
const TOKEN_B = 'b'.repeat(64);
// 2026-12-12 18:00 UTC = 10:00 AM in Los Angeles, 7:00 PM in Paris.
const MIDDAY_PACIFIC = Date.UTC(2026, 11, 12, 18, 0, 0);
// 2026-12-13 07:00 UTC = 11:00 PM in Los Angeles.
const NIGHT_PACIFIC = Date.UTC(2026, 11, 13, 7, 0, 0);

let config: ApnsConfig;
let publicKey: KeyLike;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const pair = await generateKeyPair('ES256', { extractable: true });
  publicKey = pair.publicKey;
  config = { keyId: 'APNSKEY123', teamId: 'TEAM123456', privateKey: await exportPKCS8(pair.privateKey), topic: 'com.example.tresfort' };
});

beforeEach(() => resetApnsProviderTokenForTests());

async function devLogin(): Promise<{ jwt: string; userId: string }> {
  const r = await SELF.fetch(`${BASE}/auth/dev`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: 'test-dev' }),
  });
  expect(r.status).toBe(200);
  const body = await r.json<{ jwt: string; user: { id: string } }>();
  return { jwt: body.jwt, userId: body.user.id };
}

const auth = (jwt: string) => ({ 'content-type': 'application/json', Authorization: `Bearer ${jwt}` });

async function addUser(id: string, timezone: string | null): Promise<void> {
  await env.DB.prepare('INSERT INTO users (id, apple_sub, created_at, timezone) VALUES (?1, ?1, 1, ?2)').bind(id, timezone).run();
}

async function addToken(userId: string, token: string, environment = 'production'): Promise<void> {
  await env.DB
    .prepare(`INSERT INTO push_tokens (token, user_id, app_session_id, platform, environment, created_at, updated_at)
              VALUES (?1, ?2, 'test-session', 'ios', ?3, 1, 1)`)
    .bind(token, userId, environment)
    .run();
}

async function tokensFor(userId: string): Promise<string[]> {
  const rows = await env.DB.prepare('SELECT token FROM push_tokens WHERE user_id = ?1 ORDER BY token').bind(userId).all<{ token: string }>();
  return rows.results.map((r) => r.token);
}

type Call = { url: string; init: RequestInit };
function stubFetcher(responses: Array<() => Response>): { calls: Call[]; fetcher: (url: string, init: RequestInit) => Promise<Response> } {
  const calls: Call[] = [];
  let i = 0;
  return {
    calls,
    fetcher: async (url, init) => {
      calls.push({ url, init });
      const make = responses[Math.min(i++, responses.length - 1)];
      return make!();
    },
  };
}
const ok = () => new Response(null, { status: 200 });

const message = { alert: { title: 'Alex missed a workout', body: 'Kettlebell A is up today.' } };

describe('push token routes', () => {
  it('registers, moves between accounts, lists and removes a device token', async () => {
    const { jwt, userId } = await devLogin();
    const put = await SELF.fetch(`${BASE}/api/me/push-token`, {
      method: 'PUT', headers: auth(jwt), body: JSON.stringify({ token: TOKEN_A, environment: 'sandbox' }),
    });
    expect(put.status).toBe(200);
    expect(await tokensFor(userId)).toEqual([TOKEN_A]);

    const status = await SELF.fetch(`${BASE}/api/me/push`, { headers: auth(jwt) });
    expect(await status.json()).toEqual({ enabled: false, devices: 1 });

    // The same device signs in to another account: the token moves.
    await addUser('push-other', 'UTC');
    await addToken('push-other', TOKEN_B);
    await env.DB.prepare('UPDATE push_tokens SET user_id = ?1 WHERE token = ?2').bind('push-other', TOKEN_A).run();
    const again = await SELF.fetch(`${BASE}/api/me/push-token`, {
      method: 'PUT', headers: auth(jwt), body: JSON.stringify({ token: TOKEN_A, environment: 'production' }),
    });
    expect(again.status).toBe(200);
    expect(await tokensFor(userId)).toEqual([TOKEN_A]);
    expect(await tokensFor('push-other')).toEqual([TOKEN_B]);

    // Another account can't remove it.
    const del = await SELF.fetch(`${BASE}/api/me/push-token`, {
      method: 'DELETE', headers: auth(jwt), body: JSON.stringify({ token: TOKEN_B }),
    });
    expect(await del.json()).toEqual({ removed: false });
    const mine = await SELF.fetch(`${BASE}/api/me/push-token`, {
      method: 'DELETE', headers: auth(jwt), body: JSON.stringify({ token: TOKEN_A }),
    });
    expect(await mine.json()).toEqual({ removed: true });
    expect(await tokensFor(userId)).toEqual([]);
  });

  it('refuses malformed tokens and environments', async () => {
    const { jwt } = await devLogin();
    for (const body of [{ token: 'xyz', environment: 'production' }, { token: 'A'.repeat(64), environment: 'production' }, { token: TOKEN_A, environment: 'staging' }, {}]) {
      const r = await SELF.fetch(`${BASE}/api/me/push-token`, { method: 'PUT', headers: auth(jwt), body: JSON.stringify(body) });
      expect(r.status).toBe(400);
    }
  });

  it('keeps at most ten devices per account, dropping the oldest', async () => {
    const { jwt, userId } = await devLogin();
    for (let i = 0; i < MAX_PUSH_TOKENS_PER_USER + 2; i++) {
      const token = i.toString(16).padStart(64, '0');
      const r = await SELF.fetch(`${BASE}/api/me/push-token`, {
        method: 'PUT', headers: auth(jwt), body: JSON.stringify({ token, environment: 'production' }),
      });
      expect(r.status).toBe(200);
      await env.DB.prepare('UPDATE push_tokens SET updated_at = ?1 WHERE token = ?2').bind(i, token).run();
    }
    const kept = await tokensFor(userId);
    expect(kept).toHaveLength(MAX_PUSH_TOKENS_PER_USER);
    expect(kept).not.toContain('0'.padStart(64, '0'));
  });

  it("sign-out removes that session's devices", async () => {
    const { jwt, userId } = await devLogin();
    await SELF.fetch(`${BASE}/api/me/push-token`, {
      method: 'PUT', headers: auth(jwt), body: JSON.stringify({ token: TOKEN_A, environment: 'production' }),
    });
    expect(await tokensFor(userId)).toEqual([TOKEN_A]);
    const out = await SELF.fetch(`${BASE}/auth/logout`, { method: 'POST', headers: auth(jwt) });
    expect(out.status).toBe(200);
    expect(await tokensFor(userId)).toEqual([]);
  });

  it('a revoked session can neither keep nor register a device', async () => {
    await addUser('push-race', 'UTC');
    expect(await registerPushToken(env.DB, 'push-race', 'sess-race', TOKEN_A, 'production')).toEqual({ ok: true });
    await revokeAppSession(env.DB, 'push-race', 'sess-race', Date.now() + 60_000);
    expect(await tokensFor('push-race')).toEqual([]);
    // A registration that passed auth before sign-out but writes after it.
    expect(await registerPushToken(env.DB, 'push-race', 'sess-race', TOKEN_A, 'production')).toEqual({ ok: false });
    expect(await tokensFor('push-race')).toEqual([]);
  });

  it('test send reports disabled when the Worker has no APNs key', async () => {
    const { jwt } = await devLogin();
    const r = await SELF.fetch(`${BASE}/api/me/push/test`, { method: 'POST', headers: auth(jwt) });
    expect(await r.json()).toEqual({ status: 'disabled', devices: 0 });
  });
});

describe('quiet hours', () => {
  it('reads the hour in the member time zone', () => {
    expect(localHour('America/Los_Angeles', MIDDAY_PACIFIC)).toBe(10);
    expect(localHour('Europe/Paris', MIDDAY_PACIFIC)).toBe(19);
    expect(localHour('Not/AZone', MIDDAY_PACIFIC)).toBeNull();
  });

  it('is quiet from 9 PM to 7 AM, falling back to Pacific time', () => {
    expect(inQuietHours('America/Los_Angeles', MIDDAY_PACIFIC)).toBe(false);
    expect(inQuietHours('America/Los_Angeles', NIGHT_PACIFIC)).toBe(true);
    expect(inQuietHours('Asia/Tokyo', NIGHT_PACIFIC)).toBe(false); // 4 PM in Tokyo
    expect(inQuietHours(null, NIGHT_PACIFIC)).toBe(true);
    expect(inQuietHours('Not/AZone', MIDDAY_PACIFIC)).toBe(false);
  });
});

describe('sendPushNotification', () => {
  it('signs a provider token and sends an alert to every device', async () => {
    await addUser('push-send', 'America/Los_Angeles');
    await addToken('push-send', TOKEN_A, 'production');
    await addToken('push-send', TOKEN_B, 'sandbox');
    const stub = stubFetcher([ok]);
    const result = await sendPushNotification(env.DB, { config, fetcher: stub.fetcher, now: MIDDAY_PACIFIC }, {
      recipientId: 'push-send', kind: 'buddy_missed', dedupeKey: 'k1', message: { ...message, category: 'BUDDY', threadId: 'buddy:alex', collapseId: 'c1' },
    });
    expect(result).toEqual({ status: 'sent', devices: 2 });
    const urls = stub.calls.map((c) => c.url).sort();
    expect(urls).toEqual([
      `https://api.push.apple.com/3/device/${TOKEN_A}`,
      `https://api.sandbox.push.apple.com/3/device/${TOKEN_B}`,
    ]);
    const first = stub.calls[0]!;
    const headers = first.init.headers as Record<string, string>;
    expect(headers['apns-topic']).toBe('com.example.tresfort');
    expect(headers['apns-push-type']).toBe('alert');
    expect(headers['apns-collapse-id']).toBe('c1');
    const jwt = (headers.authorization ?? '').replace(/^bearer /, '');
    const verified = await jwtVerify(jwt, publicKey, { issuer: 'TEAM123456' });
    expect(verified.protectedHeader).toMatchObject({ alg: 'ES256', kid: 'APNSKEY123' });
    expect(JSON.parse(first.init.body as string)).toEqual({
      aps: { alert: message.alert, sound: 'default', category: 'BUDDY', 'thread-id': 'buddy:alex' },
    });
    const log = await env.DB.prepare('SELECT status, devices, kind FROM notification_log WHERE dedupe_key = ?1').bind('k1').first();
    expect(log).toEqual({ status: 'sent', devices: 2, kind: 'buddy_missed' });
  });

  it('never sends the same dedupe key twice', async () => {
    await addUser('push-dup', 'America/Los_Angeles');
    await addToken('push-dup', TOKEN_A);
    const stub = stubFetcher([ok]);
    const deps = { config, fetcher: stub.fetcher, now: MIDDAY_PACIFIC };
    const req = { recipientId: 'push-dup', kind: 'buddy_missed', dedupeKey: 'dup', message };
    expect((await sendPushNotification(env.DB, deps, req)).status).toBe('sent');
    expect((await sendPushNotification(env.DB, deps, req)).status).toBe('duplicate');
    expect(stub.calls).toHaveLength(1);
  });

  it('waits out quiet hours unless the member asked for the send', async () => {
    await addUser('push-quiet', 'America/Los_Angeles');
    await addToken('push-quiet', TOKEN_A);
    const stub = stubFetcher([ok]);
    const deps = { config, fetcher: stub.fetcher, now: NIGHT_PACIFIC };
    expect(await sendPushNotification(env.DB, deps, { recipientId: 'push-quiet', kind: 'buddy_missed', dedupeKey: 'q', message }))
      .toEqual({ status: 'quiet', devices: 0 });
    expect(stub.calls).toHaveLength(0);
    // Not logged, so the same key sends once the morning comes.
    expect((await sendPushNotification(env.DB, { ...deps, now: MIDDAY_PACIFIC }, { recipientId: 'push-quiet', kind: 'buddy_missed', dedupeKey: 'q', message })).status).toBe('sent');
    expect((await sendPushNotification(env.DB, deps, { recipientId: 'push-quiet', kind: 'test', dedupeKey: 't', message, respectQuietHours: false })).status).toBe('sent');
  });

  it('forgets tokens APNs says are dead and reports no device', async () => {
    await addUser('push-dead', 'UTC');
    await addToken('push-dead', TOKEN_A);
    await addToken('push-dead', TOKEN_B);
    const stub = stubFetcher([
      () => new Response(JSON.stringify({ reason: 'Unregistered' }), { status: 410 }),
      () => new Response(JSON.stringify({ reason: 'BadDeviceToken' }), { status: 400 }),
    ]);
    const result = await sendPushNotification(env.DB, { config, fetcher: stub.fetcher, now: MIDDAY_PACIFIC }, {
      recipientId: 'push-dead', kind: 'buddy_missed', dedupeKey: 'dead', message,
    });
    expect(result).toEqual({ status: 'no_device', devices: 0 });
    expect(await tokensFor('push-dead')).toEqual([]);
  });

  it('retries a send that failed because APNs was unavailable', async () => {
    await addUser('push-retry', 'UTC');
    await addToken('push-retry', TOKEN_A);
    const down = stubFetcher([() => new Response(JSON.stringify({ reason: 'ServiceUnavailable' }), { status: 503 })]);
    const req = { recipientId: 'push-retry', kind: 'buddy_missed', dedupeKey: 'retry', message };
    expect(await sendPushNotification(env.DB, { config, fetcher: down.fetcher, now: MIDDAY_PACIFIC }, req)).toEqual({ status: 'failed', devices: 0 });
    expect(await tokensFor('push-retry')).toEqual([TOKEN_A]);
    const up = stubFetcher([ok]);
    expect(await sendPushNotification(env.DB, { config, fetcher: up.fetcher, now: MIDDAY_PACIFIC }, req)).toEqual({ status: 'sent', devices: 1 });
    expect(await sendPushNotification(env.DB, { config, fetcher: up.fetcher, now: MIDDAY_PACIFIC }, req)).toEqual({ status: 'duplicate', devices: 0 });
  });

  it('does nothing when push is not configured, and logs a member with no devices', async () => {
    await addUser('push-none', 'UTC');
    expect(await sendPushNotification(env.DB, { config: null, now: MIDDAY_PACIFIC }, { recipientId: 'push-none', kind: 'x', dedupeKey: 'n1', message }))
      .toEqual({ status: 'disabled', devices: 0 });
    expect(await sendPushNotification(env.DB, { config, now: MIDDAY_PACIFIC }, { recipientId: 'push-none', kind: 'x', dedupeKey: 'n2', message }))
      .toEqual({ status: 'no_device', devices: 0 });
  });

  it('puts app fields beside aps without message text in the log', () => {
    expect(JSON.parse(apnsPayload({ ...message, data: { kind: 'buddy_missed', member: 'u1' } }))).toEqual({
      aps: { alert: message.alert, sound: 'default' }, kind: 'buddy_missed', member: 'u1',
    });
  });

  it('keeps the dedupe key free when the APNs key cannot sign', async () => {
    await addUser('push-badkey', 'UTC');
    await addToken('push-badkey', TOKEN_A);
    const stub = stubFetcher([ok]);
    const req = { recipientId: 'push-badkey', kind: 'x', dedupeKey: 'badkey', message };
    await expect(sendPushNotification(env.DB, { config: { ...config, privateKey: 'not a key' }, fetcher: stub.fetcher, now: MIDDAY_PACIFIC }, req))
      .rejects.toThrow();
    expect(await env.DB.prepare('SELECT 1 FROM notification_log WHERE dedupe_key = ?1').bind('badkey').first()).toBeNull();
    resetApnsProviderTokenForTests();
    expect(await sendPushNotification(env.DB, { config, fetcher: stub.fetcher, now: MIDDAY_PACIFIC }, req)).toEqual({ status: 'sent', devices: 1 });
  });

  it('never resends after a connection error, since the push may have arrived', async () => {
    await addUser('push-unknown', 'UTC');
    await addToken('push-unknown', TOKEN_A);
    const req = { recipientId: 'push-unknown', kind: 'x', dedupeKey: 'unknown', message };
    const broken = async () => { throw new Error('connection reset'); };
    expect(await sendPushNotification(env.DB, { config, fetcher: broken, now: MIDDAY_PACIFIC }, req)).toEqual({ status: 'uncertain', devices: 0 });
    const stub = stubFetcher([ok]);
    expect(await sendPushNotification(env.DB, { config, fetcher: stub.fetcher, now: MIDDAY_PACIFIC }, req)).toEqual({ status: 'duplicate', devices: 0 });
    expect(stub.calls).toHaveLength(0);
    expect(await tokensFor('push-unknown')).toEqual([TOKEN_A]);
  });
});
