// Sign in with Google and linked sign-ins (docs/plans/android-app P1,
// spec.md). Google's keys are never fetched: the verifier is injected, as
// the Apple provider tests inject Apple's.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT_APPLE_SUB_PREFIX,
  deleteUserAccount,
  ensureOwnerUser,
  exportUserData,
  findOwnerRow,
  isAppleSubject,
  isBootstrapClaimEligible,
  upsertUser,
} from '../src/db';
import { issueAppJwt } from '../src/auth';
import { createAuthRoutes, type AuthRouteDependencies } from '../src/routes/auth';
import type { Env } from '../src/types';

const SECRET = 'route-test-jwt-secret';
const CLIENT_IDS = 'web-client.apps.googleusercontent.com, second-client.apps.googleusercontent.com';

function routeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: env.DB,
    APPLE_BUNDLE_ID: 'com.example.tresfort',
    APPLE_WEB_SERVICES_ID: 'com.example.tresfort.web',
    APP_JWT_SECRET: SECRET,
    OWNER_APPLE_SUB: 'configured-owner-that-never-matches',
    GOOGLE_CLIENT_IDS: CLIENT_IDS,
    ...overrides,
  } as Env;
}

type Verify = AuthRouteDependencies['verifyGoogleIdentityToken'];

function routesWith(google: Record<string, { sub: string; email?: string | null; nonce?: string | null }>) {
  const verifyGoogle = vi.fn<Verify>(async (token) => {
    const claims = google[token];
    if (!claims) throw new Error('bad token');
    return { sub: claims.sub, email: claims.email ?? null, nonce: claims.nonce ?? 'n-1' };
  });
  const verifyApple = vi.fn<AuthRouteDependencies['verifyAppleIdentityToken']>(async (token) => {
    if (!token.startsWith('apple:')) throw new Error('bad token');
    const [, sub, audience, nonce] = token.split(':');
    return { sub: sub!, email: null, audience: audience || 'com.example.tresfort', nonce: nonce || null };
  });
  return {
    routes: createAuthRoutes({ verifyGoogleIdentityToken: verifyGoogle, verifyAppleIdentityToken: verifyApple }),
    verifyGoogle,
  };
}

async function call(
  routes: ReturnType<typeof createAuthRoutes>,
  method: string,
  path: string,
  body?: Record<string, unknown>,
  jwt?: string,
  bindings = routeEnv(),
) {
  const response = await routes.request(`https://lift-coach.test${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(jwt ? { authorization: `Bearer ${jwt}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }, bindings);
  return { status: response.status, json: (await response.json()) as Record<string, any> };
}

function claimsOf(jwt: string): Record<string, unknown> {
  const part = jwt.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), '=')));
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe('POST /auth/google', () => {
  it('is off until GOOGLE_CLIENT_IDS is set', async () => {
    const { routes } = routesWith({});
    const r = await call(routes, 'POST', '/google', { idToken: 't', nonce: 'n-1' }, undefined,
      routeEnv({ GOOGLE_CLIENT_IDS: undefined }));
    expect(r.status).toBe(404);
    expect(r.json.error).toBe('google_sign_in_disabled');
  });

  it('creates an account only when asked, as an Android sign-in, and signs it in again', async () => {
    const sub = `g-${crypto.randomUUID()}`;
    const { routes, verifyGoogle } = routesWith({ tok: { sub, email: 'member@example.com' } });
    const unknown = await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', fullName: 'Sam' });
    expect(unknown.status).toBe(404);
    expect(unknown.json.error).toBe('no_account');
    expect((await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', create: 'yes' })).status).toBe(400);
    const none = await env.DB.prepare('SELECT COUNT(*) AS n FROM user_identities WHERE subject = ?1')
      .bind(sub).first<{ n: number }>();
    expect(none!.n).toBe(0);

    const first = await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', fullName: 'Sam', create: true });
    expect(first.status).toBe(200);
    expect(verifyGoogle).toHaveBeenCalledWith('tok', [
      'web-client.apps.googleusercontent.com',
      'second-client.apps.googleusercontent.com',
    ]);
    expect(first.json.user).toEqual({ id: expect.any(String), email: 'member@example.com', display_name: 'Sam' });
    expect(claimsOf(first.json.jwt).client).toBe('android');

    const row = await env.DB.prepare('SELECT apple_sub FROM users WHERE id = ?1')
      .bind(first.json.user.id).first<{ apple_sub: string }>();
    expect(row!.apple_sub).toBe(ACCOUNT_APPLE_SUB_PREFIX + first.json.user.id);
    expect(isAppleSubject(row!.apple_sub)).toBe(false);

    const again = await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1' });
    expect(again.json.user.id).toBe(first.json.user.id);
    const retried = await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', create: true });
    expect(retried.json.user.id).toBe(first.json.user.id);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM user_identities WHERE subject = ?1')
      .bind(sub).first<{ n: number }>();
    expect(count!.n).toBe(1);
  });

  it('marks a web sign-in as the web', async () => {
    const { routes } = routesWith({ tok: { sub: `g-${crypto.randomUUID()}` } });
    const r = await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', client: 'web', create: true });
    expect(claimsOf(r.json.jwt).client).toBe('web');
  });

  it('refuses a wrong nonce, a bad token, a missing token and an unknown client', async () => {
    const { routes } = routesWith({ tok: { sub: `g-${crypto.randomUUID()}` } });
    expect((await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'other' })).status).toBe(401);
    expect((await call(routes, 'POST', '/google', { idToken: 'tok' })).status).toBe(401);
    expect((await call(routes, 'POST', '/google', { idToken: 'nope', nonce: 'n-1' })).status).toBe(401);
    expect((await call(routes, 'POST', '/google', { nonce: 'n-1' })).status).toBe(400);
    expect((await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', client: 'ios' })).status).toBe(400);
    const users = await env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE apple_sub LIKE 'tres-fort:account:%'`)
      .first<{ n: number }>();
    expect(users!.n).toBe(0);
  });

  it('never makes a Google account the owner or blocks the Apple owner bootstrap', async () => {
    const { routes } = routesWith({ tok: { sub: `g-${crypto.randomUUID()}` } });
    await env.DB.prepare('DELETE FROM users').run();
    await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', create: true });
    expect(await findOwnerRow(env.DB, undefined)).toBeNull();
    expect(await isBootstrapClaimEligible(env.DB)).toBe(true);
    // The static MCP bearer still seeds the bootstrap owner beside it.
    const owner = await ensureOwnerUser(env.DB, undefined);
    expect(owner?.apple_sub).toBe('mcp-owner');
  });

  it('keeps the owner when an earlier Google account links Apple', async () => {
    const unpinned = routeEnv({ OWNER_APPLE_SUB: undefined });
    const { routes } = routesWith({ tok: { sub: `g-${crypto.randomUUID()}` } });
    await env.DB.prepare('DELETE FROM users').run();
    const signIn = await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', create: true }, undefined, unpinned);
    const owner = (await ensureOwnerUser(env.DB, undefined))!;
    const linked = await call(routes, 'POST', '/identities/apple',
      { identityToken: `apple:apple-${crypto.randomUUID()}` }, signIn.json.jwt, unpinned);
    expect(linked.status).toBe(200);
    expect((await findOwnerRow(env.DB, undefined))!.id).toBe(owner.id);
    expect(await isBootstrapClaimEligible(env.DB)).toBe(true);
  });
});

describe('/auth/identities', () => {
  it('links Google to an Apple account, audited as the Android app', async () => {
    const apple = await upsertUser(env.DB, `apple-${crypto.randomUUID()}`, 'a@example.com', null);
    const jwt = await issueAppJwt(apple.id, SECRET, { client: 'android' });
    const { routes } = routesWith({ tok: { sub: `g-${crypto.randomUUID()}`, email: 'g@example.com' } });

    const before = await call(routes, 'GET', '/identities', undefined, jwt);
    expect(before.json.identities.map((i: { provider: string }) => i.provider)).toEqual(['apple']);

    const linked = await call(routes, 'POST', '/identities/google', { idToken: 'tok', nonce: 'n-1' }, jwt);
    expect(linked.status).toBe(200);
    expect(linked.json.linked).toBe(true);
    expect(linked.json.identities.map((i: { provider: string }) => i.provider)).toEqual(['apple', 'google']);
    const audit = await env.DB.prepare(`SELECT actor, args FROM audit_log WHERE user_id = ?1 AND tool = 'link_identity'`)
      .bind(apple.id).first<{ actor: string; args: string }>();
    expect(audit).toEqual({ actor: 'android', args: '{"provider":"google"}' });

    const repeat = await call(routes, 'POST', '/identities/google', { idToken: 'tok', nonce: 'n-1' }, jwt);
    expect(repeat.status).toBe(200);
    expect(repeat.json.linked).toBe(false);

    // Google then signs in to the same account.
    const signIn = await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1' });
    expect(signIn.json.user.id).toBe(apple.id);
  });

  it('refuses a Google identity another account holds, and a second Google', async () => {
    const taken = `g-${crypto.randomUUID()}`;
    const { routes } = routesWith({ taken: { sub: taken }, other: { sub: `g-${crypto.randomUUID()}` } });
    await call(routes, 'POST', '/google', { idToken: 'taken', nonce: 'n-1', create: true });
    const member = await upsertUser(env.DB, `apple-${crypto.randomUUID()}`, null, null);
    const jwt = await issueAppJwt(member.id, SECRET);
    const inUse = await call(routes, 'POST', '/identities/google', { idToken: 'taken', nonce: 'n-1' }, jwt);
    expect(inUse.status).toBe(409);
    expect(inUse.json.error).toBe('identity_in_use');

    await call(routes, 'POST', '/identities/google', { idToken: 'other', nonce: 'n-1' }, jwt);
    const holder = await env.DB.prepare(`SELECT user_id FROM user_identities WHERE subject = ?1`).bind(taken)
      .first<{ user_id: string }>();
    expect(holder!.user_id).not.toBe(member.id);
  });

  it('links Apple to a Google account, refusing an Apple identity already in use', async () => {
    const { routes } = routesWith({ tok: { sub: `g-${crypto.randomUUID()}` } });
    const signIn = await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', create: true });
    const jwt = signIn.json.jwt as string;

    const existing = await upsertUser(env.DB, `apple-held-${crypto.randomUUID()}`, null, null);
    const inUse = await call(routes, 'POST', '/identities/apple', { identityToken: `apple:${existing.apple_sub}` }, jwt);
    expect(inUse.status).toBe(409);
    expect(inUse.json.error).toBe('identity_in_use');
    // The configured owner's Apple identity is never linked to a Google account.
    const ownerSub = await call(routes, 'POST', '/identities/apple',
      { identityToken: 'apple:configured-owner-that-never-matches' }, jwt);
    expect(ownerSub.status).toBe(409);
    expect(ownerSub.json.error).toBe('identity_in_use');

    const appleSub = `apple-new-${crypto.randomUUID()}`;
    const webNoNonce = await call(routes, 'POST', '/identities/apple',
      { identityToken: `apple:${appleSub}:com.example.tresfort.web:web-nonce` }, jwt);
    expect(webNoNonce.status).toBe(401);
    const linked = await call(routes, 'POST', '/identities/apple',
      { identityToken: `apple:${appleSub}:com.example.tresfort.web:web-nonce`, nonce: 'web-nonce' }, jwt);
    expect(linked.status).toBe(200);
    expect(linked.json.identities.map((i: { provider: string }) => i.provider)).toEqual(['apple', 'google']);
    const row = await env.DB.prepare('SELECT apple_sub FROM users WHERE id = ?1').bind(signIn.json.user.id)
      .first<{ apple_sub: string }>();
    expect(row!.apple_sub).toBe(appleSub);

    const second = await call(routes, 'POST', '/identities/apple', { identityToken: `apple:apple-other-${crypto.randomUUID()}` }, jwt);
    expect(second.status).toBe(409);
    expect(second.json.error).toBe('provider_already_linked');
  });

  it('keeps the last sign-in and removes Google once Apple is linked', async () => {
    const { routes } = routesWith({ tok: { sub: `g-${crypto.randomUUID()}` } });
    const signIn = await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', create: true });
    const jwt = signIn.json.jwt as string;
    const last = await call(routes, 'DELETE', '/identities/google', undefined, jwt);
    expect(last.status).toBe(409);
    expect(last.json.error).toBe('last_sign_in');

    await call(routes, 'POST', '/identities/apple', { identityToken: `apple:apple-${crypto.randomUUID()}` }, jwt);
    const removed = await call(routes, 'DELETE', '/identities/google', undefined, jwt);
    expect(removed.status).toBe(200);
    expect(removed.json.identities.map((i: { provider: string }) => i.provider)).toEqual(['apple']);
    expect((await call(routes, 'DELETE', '/identities/google', undefined, jwt)).status).toBe(404);
  });

  it('needs a signed-in member', async () => {
    const { routes } = routesWith({});
    expect((await call(routes, 'GET', '/identities')).status).toBe(401);
  });
});

describe('account export and deletion', () => {
  it('exports sign-ins without the subject and deletes them with the account', async () => {
    const sub = `g-${crypto.randomUUID()}`;
    const { routes } = routesWith({ tok: { sub, email: 'g@example.com' } });
    const signIn = await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', create: true });
    const userId = signIn.json.user.id as string;

    const exported = await exportUserData(env.DB, userId);
    expect(exported!.sign_in_identities).toEqual([
      { provider: 'google', email: 'g@example.com', created_at: expect.any(Number) },
    ]);
    expect(JSON.stringify(exported)).not.toContain(sub);

    await deleteUserAccount(env.DB, userId, 'configured-owner-that-never-matches', crypto.randomUUID());
    const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM user_identities WHERE subject = ?1')
      .bind(sub).first<{ n: number }>();
    expect(left!.n).toBe(0);

    // The identity is free again: signing in creates a fresh account.
    const fresh = await call(routes, 'POST', '/google', { idToken: 'tok', nonce: 'n-1', create: true });
    expect(fresh.json.user.id).not.toBe(userId);
  });
});
