// Sign in with Apple on Android through the web gateway (docs/plans/android-app
// P1, spec.md): a one-time handoff code bound to the app's PKCE challenge,
// exchanged at POST /auth/handoff. Apple's keys are never fetched: the
// verifier is injected, as the Apple provider tests inject it.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createAuthHandoff, deleteUserAccount, pkceS256, upsertUser } from '../src/db';
import { androidCertFingerprints, ANDROID_PACKAGE } from '../src/assetLinks';
import { createAuthRoutes, type AuthRouteDependencies } from '../src/routes/auth';
import { inviteLinkRoutes } from '../src/routes/invites';
import type { Env } from '../src/types';

const SECRET = 'route-test-jwt-secret';
const WEB_ID = 'com.example.tresfort.web';

function routeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: env.DB,
    APPLE_BUNDLE_ID: 'com.example.tresfort',
    APPLE_WEB_SERVICES_ID: WEB_ID,
    APP_JWT_SECRET: SECRET,
    OWNER_APPLE_SUB: 'configured-owner-that-never-matches',
    ...overrides,
  } as Env;
}

const routes = createAuthRoutes({
  verifyAppleIdentityToken: vi.fn<AuthRouteDependencies['verifyAppleIdentityToken']>(async (token) => {
    if (!token.startsWith('apple:')) throw new Error('bad token');
    const [, sub, audience, nonce] = token.split(':');
    return { sub: sub!, email: null, audience: audience || 'com.example.tresfort', nonce: nonce || null };
  }),
});

async function post(path: string, body: Record<string, unknown>) {
  const response = await routes.request(`https://lift-coach.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, routeEnv());
  return { status: response.status, json: (await response.json()) as Record<string, any> };
}

function claimsOf(jwt: string): Record<string, unknown> {
  const part = jwt.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), '=')));
}

const VERIFIER = 'v'.repeat(20) + '-._~' + 'A1'.repeat(12);

async function startHandoff(sub = `apple-${crypto.randomUUID()}`, verifier = VERIFIER) {
  const started = await post('/apple', {
    identityToken: `apple:${sub}:${WEB_ID}:n-1`,
    nonce: 'n-1',
    handoff_challenge: await pkceS256(verifier),
  });
  return { sub, ...started };
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe('Sign in with Apple handoff for Android', () => {
  it('returns a handoff code instead of a session, and the code signs the Android app in once', async () => {
    const started = await startHandoff();
    expect(started.status).toBe(200);
    expect(started.json.jwt).toBeUndefined();
    expect(started.json.handoff_code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await env.DB.prepare('SELECT code_sha256, client FROM auth_handoffs').all<{ code_sha256: string; client: string }>();
    expect(stored.results.some((row) => row.code_sha256 === started.json.handoff_code)).toBe(false);

    const exchanged = await post('/handoff', { code: started.json.handoff_code, code_verifier: VERIFIER });
    expect(exchanged.status).toBe(200);
    expect(claimsOf(exchanged.json.jwt).client).toBe('android');
    const user = await env.DB.prepare('SELECT id FROM users WHERE apple_sub = ?1').bind(started.sub).first<{ id: string }>();
    expect(exchanged.json.user.id).toBe(user!.id);

    const again = await post('/handoff', { code: started.json.handoff_code, code_verifier: VERIFIER });
    expect(again.status).toBe(400);
    expect(again.json.error).toBe('handoff_failed');
  });

  it('burns the code on a wrong verifier, and refuses an expired code', async () => {
    const wrong = await startHandoff();
    const refused = await post('/handoff', { code: wrong.json.handoff_code, code_verifier: 'w'.repeat(43) });
    expect(refused.status).toBe(400);
    const afterWrong = await post('/handoff', { code: wrong.json.handoff_code, code_verifier: VERIFIER });
    expect(afterWrong.status).toBe(400);

    const late = await startHandoff();
    await env.DB.prepare('UPDATE auth_handoffs SET expires_at = ?1').bind(Date.now() - 1).run();
    const expired = await post('/handoff', { code: late.json.handoff_code, code_verifier: VERIFIER });
    expect(expired.status).toBe(400);

    const malformed = await post('/handoff', { code: 'x', code_verifier: 'short' });
    expect(malformed.status).toBe(400);
  });

  it('accepts a handoff only from the web redirect, with a well-formed challenge', async () => {
    const challenge = await pkceS256(VERIFIER);
    const native = await post('/apple', { identityToken: `apple:apple-${crypto.randomUUID()}`, handoff_challenge: challenge });
    expect(native.status).toBe(400);
    expect(native.json.error).toBe('invalid_handoff_challenge');

    const malformed = await post('/apple', {
      identityToken: `apple:apple-${crypto.randomUUID()}:${WEB_ID}:n-1`, nonce: 'n-1', handoff_challenge: 'plain-verifier',
    });
    expect(malformed.status).toBe(400);
    expect(malformed.json.error).toBe('invalid_handoff_challenge');

    const noNonce = await post('/apple', {
      identityToken: `apple:apple-${crypto.randomUUID()}:${WEB_ID}:n-1`, handoff_challenge: challenge,
    });
    expect(noNonce.status).toBe(401);
  });

  it('deletes a member\'s pending handoffs with the account', async () => {
    const member = await upsertUser(env.DB, `apple-${crypto.randomUUID()}`, null, null);
    await createAuthHandoff(env.DB, member.id, await pkceS256(VERIFIER), 'android');
    await deleteUserAccount(env.DB, member.id, 'configured-owner-that-never-matches', crypto.randomUUID());
    const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM auth_handoffs WHERE user_id = ?1').bind(member.id)
      .first<{ n: number }>();
    expect(left!.n).toBe(0);
  });
});

describe('Digital Asset Links', () => {
  const FINGERPRINT = Array.from({ length: 32 }, (_, i) => (i * 7 % 256).toString(16).padStart(2, '0')).join(':');

  it('serves no file until the signing fingerprints are set', async () => {
    const response = await inviteLinkRoutes.request('/.well-known/assetlinks.json', {}, routeEnv());
    expect(response.status).toBe(404);
  });

  it('names the Android package and its certificate fingerprints', async () => {
    const response = await inviteLinkRoutes.request('/.well-known/assetlinks.json', {},
      routeEnv({ ANDROID_CERT_SHA256: ` ${FINGERPRINT} ` }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual([{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: [FINGERPRINT.toUpperCase()] },
    }]);
  });

  it('refuses a malformed fingerprint list entirely', () => {
    expect(androidCertFingerprints(`${FINGERPRINT},not-a-fingerprint`)).toEqual([]);
    expect(androidCertFingerprints(undefined)).toEqual([]);
  });
});
