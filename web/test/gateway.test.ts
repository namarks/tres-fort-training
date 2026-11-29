import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ANDROID_SIGNED_IN_PATH, FALLBACK_PAGE_TOKENS, GOOGLE_SIGNIN_COOKIE, handle, isAllowedWrite, isWebSession, safeReturnPath, SESSION_COOKIE, SIGNIN_COOKIE, type Fetchable, type GatewayEnv } from '../worker/gateway';

const ORIGIN = 'https://app.tresfort.app';

function base64url(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** An app JWT shape; the gateway reads only its claims, the API checks the signature. */
function fakeJwt(claims: Record<string, unknown>): string {
  return `${base64url('{"alg":"HS256","typ":"JWT"}')}.${base64url(JSON.stringify(claims))}.signature`;
}

const WEB_JWT = fakeJwt({ sub: 'user-1', client: 'web', iat: 1, exp: 2 });
const APP_JWT = fakeJwt({ sub: 'user-1', iat: 1, exp: 2 });

function makeEnv(api: (request: Request) => Promise<Response> | Response = () => new Response('{}')) {
  const apiFetch = vi.fn(async (request: Request) => api(request));
  const assetFetch = vi.fn(async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }));
  const env: GatewayEnv = {
    API: { fetch: apiFetch } as Fetchable,
    ASSETS: { fetch: assetFetch } as Fetchable,
    APPLE_WEB_SERVICES_ID: 'com.example.tresfort.web',
    WEB_ORIGIN: ORIGIN,
  };
  return { env, apiFetch, assetFetch };
}

function setCookies(response: Response): string[] {
  return response.headers.getSetCookie();
}

function cookieValue(response: Response, name: string): string | undefined {
  for (const header of setCookies(response)) {
    const [pair] = header.split(';');
    const [key, value] = pair!.split('=');
    if (key === name) return value;
  }
  return undefined;
}

async function startSignIn(env: GatewayEnv) {
  const response = await handle(new Request(`${ORIGIN}/auth/apple/start`), env);
  const location = new URL(response.headers.get('location')!);
  const pending = cookieValue(response, SIGNIN_COOKIE)!;
  return { response, location, pending, state: location.searchParams.get('state')!, nonce: location.searchParams.get('nonce')! };
}

function callback(fields: Record<string, string>, cookie?: string) {
  return new Request(`${ORIGIN}/auth/apple/callback`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://appleid.apple.com',
      ...(cookie ? { cookie } : {}),
    },
    body: new URLSearchParams(fields).toString(),
  });
}

describe('Sign in with Apple', () => {
  it('starts with a fresh state and nonce bound to a short-lived cookie', async () => {
    const { env } = makeEnv();
    const { response, location, pending, state, nonce } = await startSignIn(env);

    expect(response.status).toBe(302);
    expect(location.origin + location.pathname).toBe('https://appleid.apple.com/auth/authorize');
    expect(location.searchParams.get('client_id')).toBe('com.example.tresfort.web');
    expect(location.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/auth/apple/callback`);
    expect(location.searchParams.get('response_mode')).toBe('form_post');
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state).not.toBe(nonce);
    expect(pending).toBe(`${state}.${nonce}`);
    const header = setCookies(response).find((c) => c.startsWith(SIGNIN_COOKIE))!;
    expect(header).toContain('HttpOnly');
    expect(header).toContain('Secure');
    expect(header).toContain('SameSite=None');
    expect(header).toContain('Max-Age=600');

    const second = await startSignIn(env);
    expect(second.state).not.toBe(state);
  });

  it('finishes with the API, passing the cookie nonce, and stores the JWT only in an HttpOnly cookie', async () => {
    const { env, apiFetch } = makeEnv(() => Response.json({ jwt: 'app-jwt', user: { id: 'u1' } }));
    const { pending, state, nonce } = await startSignIn(env);

    const response = await handle(callback({
      state,
      code: 'ignored-code',
      id_token: 'apple-id-token',
      user: JSON.stringify({ name: { firstName: 'Ada', lastName: 'Lovelace' }, email: 'a@example.com' }),
    }, `${SIGNIN_COOKIE}=${pending}`), env);

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/');
    expect(cookieValue(response, SESSION_COOKIE)).toBe('app-jwt');
    const session = setCookies(response).find((c) => c.startsWith(SESSION_COOKIE))!;
    expect(session).toMatch(/HttpOnly; Secure; SameSite=Lax; Max-Age=5184000/);
    expect(cookieValue(response, SIGNIN_COOKIE)).toBe('');

    const sent = apiFetch.mock.calls[0]![0] as Request;
    expect(new URL(sent.url).pathname).toBe('/auth/apple');
    expect(await sent.json()).toEqual({ identityToken: 'apple-id-token', nonce, fullName: 'Ada Lovelace' });
  });

  it('rejects a callback whose state does not match the cookie, without calling the API', async () => {
    const { env, apiFetch } = makeEnv();
    const { pending } = await startSignIn(env);

    for (const request of [
      callback({ state: 'forged', id_token: 't' }, `${SIGNIN_COOKIE}=${pending}`),
      callback({ id_token: 't' }, `${SIGNIN_COOKIE}=${pending}`),
      callback({ state: pending.split('.')[0]!, id_token: 't' }),
    ]) {
      const response = await handle(request, env);
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('/?signin=failed');
      expect(cookieValue(response, SESSION_COOKIE)).toBeUndefined();
    }
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('reports a cancelled sign-in and an API refusal without setting a session', async () => {
    const { env } = makeEnv(() => Response.json({ error: 'apple_verification_failed' }, { status: 401 }));
    const { pending, state } = await startSignIn(env);

    const cancelled = await handle(callback({ state, error: 'user_cancelled_authorize' }, `${SIGNIN_COOKIE}=${pending}`), env);
    expect(cancelled.headers.get('location')).toBe('/?signin=cancelled');

    const refused = await handle(callback({ state, id_token: 't' }, `${SIGNIN_COOKIE}=${pending}`), env);
    expect(refused.headers.get('location')).toBe('/?signin=failed');
    expect(cookieValue(refused, SESSION_COOKIE)).toBeUndefined();
  });

  it('returns to an AI connection request after sign-in and rejects other destinations', async () => {
    const id = 'ab'.repeat(32);
    const returnPath = `/coach/authorize?request=${id}`;
    const { env } = makeEnv(() => Response.json({ jwt: 'app-jwt' }));
    const start = await handle(new Request(`${ORIGIN}/auth/apple/start?return=${encodeURIComponent(returnPath)}`), env);
    const pending = cookieValue(start, SIGNIN_COOKIE)!;
    expect(pending.split('.')).toHaveLength(3);
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;

    const done = await handle(callback({ state, id_token: 't' }, `${SIGNIN_COOKIE}=${pending}`), env);
    expect(done.headers.get('location')).toBe(returnPath);
    expect(cookieValue(done, SESSION_COOKIE)).toBe('app-jwt');
    const cancelled = await handle(callback({ state, error: 'user_cancelled_authorize' }, `${SIGNIN_COOKIE}=${pending}`), env);
    expect(cancelled.headers.get('location')).toBe(`${returnPath}&signin=cancelled`);

    for (const bad of ['https://evil.example/', '//evil.example', '/coach/authorize?request=xyz', `/coach/authorize?request=${id}&x=1`, '/settings']) {
      const other = await handle(new Request(`${ORIGIN}/auth/apple/start?return=${encodeURIComponent(bad)}`), env);
      expect(cookieValue(other, SIGNIN_COOKIE)!.split('.'), bad).toHaveLength(2);
    }
    expect(safeReturnPath(returnPath)).toBe(returnPath);
    expect(safeReturnPath(null)).toBeNull();
  });

  it('keeps the block handoff through sign-in and retry without accepting arbitrary fragments', async () => {
    const { env } = makeEnv(() => Response.json({ jwt: 'app-jwt' }));
    const start = await handle(new Request(`${ORIGIN}/auth/apple/start?return=${encodeURIComponent('/#block')}`), env);
    const pending = cookieValue(start, SIGNIN_COOKIE)!;
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const cookie = `${SIGNIN_COOKIE}=${pending}`;

    const done = await handle(callback({ state, id_token: 't' }, cookie), env);
    expect(done.headers.get('location')).toBe('/#block');
    expect(cookieValue(done, SESSION_COOKIE)).toBe('app-jwt');
    const cancelled = await handle(callback({ state, error: 'user_cancelled_authorize' }, cookie), env);
    expect(cancelled.headers.get('location')).toBe('/?signin=cancelled#block');
    expect(cookieValue(cancelled, SESSION_COOKIE)).toBeUndefined();
    const failed = await handle(callback({ state: 'wrong', id_token: 't' }, cookie), env);
    expect(failed.headers.get('location')).toBe('/?signin=failed#block');
    expect(cookieValue(failed, SESSION_COOKIE)).toBeUndefined();
    const refusedEnv = makeEnv(() => Response.json({ error: 'unavailable' }, { status: 410 })).env;
    const refused = await handle(callback({ state, id_token: 't' }, cookie), refusedEnv);
    expect(refused.headers.get('location')).toBe('/?signin=unavailable#block');

    for (const bad of ['//#block', '//evil.example/#block', 'https://evil.example/#block', '/%23block', '/#block/2', '/#block?next=https://evil.example', '/?next=https://evil.example#block', '/#block\n']) {
      expect(safeReturnPath(bad), bad).toBeNull();
      const other = await handle(new Request(`${ORIGIN}/auth/apple/start?return=${encodeURIComponent(bad)}`), env);
      expect(cookieValue(other, SIGNIN_COOKIE)!.split('.'), bad).toHaveLength(2);
    }
    expect(safeReturnPath('/#block')).toBe('/#block');
  });

  it('signs out only from the page itself', async () => {
    const { env } = makeEnv();
    const crossSite = await handle(new Request(`${ORIGIN}/auth/signout`, {
      method: 'POST', headers: { origin: 'https://evil.example' },
    }), env);
    expect(crossSite.status).toBe(403);

    const ok = await handle(new Request(`${ORIGIN}/auth/signout`, {
      method: 'POST', headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
    }), env);
    expect(ok.status).toBe(204);
    expect(cookieValue(ok, SESSION_COOKIE)).toBe('');
  });

  it('has no dev sign-in unless a dev secret is configured', async () => {
    const { env, apiFetch } = makeEnv();
    const response = await handle(new Request(`${ORIGIN}/auth/dev`, { method: 'POST', headers: { origin: ORIGIN } }), env);
    expect(response.status).toBe(404);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it.each([200,401])('revokes the server session before clearing the cookie (API status %s)', async status => {
    const { env, apiFetch } = makeEnv(() => Response.json({ ok:true },{ status }));
    const response = await handle(new Request(`${ORIGIN}/auth/signout`, {
      method:'POST',headers:{ origin:ORIGIN,cookie:`${SESSION_COOKIE}=${WEB_JWT}` },
    }),env);
    expect(response.status).toBe(204);
    expect(cookieValue(response,SESSION_COOKIE)).toBe('');
    const request = apiFetch.mock.calls[0]![0];
    expect(new URL(request.url).pathname).toBe('/auth/logout');
    expect(request.method).toBe('POST');
    expect(request.headers.get('Authorization')).toBe(`Bearer ${WEB_JWT}`);
  });

  it.each(['network','refusal','missing-ack'])('retains the session when revocation fails: %s', async failure => {
    const { env } = makeEnv(() => {
      if (failure === 'network') throw new Error('offline');
      return Response.json({}, { status:failure === 'refusal' ? 503 : 200 });
    });
    const response = await handle(new Request(`${ORIGIN}/auth/signout`, {
      method:'POST',headers:{ origin:ORIGIN,cookie:`${SESSION_COOKIE}=${WEB_JWT}` },
    }),env);
    expect(response.status).toBe(502);
    expect(cookieValue(response,SESSION_COOKIE)).toBeUndefined();
  });
});

describe('Sign in with Google', () => {
  const CLIENT_ID = 'web-client.apps.googleusercontent.com';
  function googleEnv(api?: (request: Request) => Promise<Response> | Response) {
    const made = makeEnv(api);
    made.env.GOOGLE_WEB_CLIENT_ID = CLIENT_ID;
    return made;
  }
  function googleCallback(fields: Record<string, string>, cookie?: string) {
    return new Request(`${ORIGIN}/auth/google/callback`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://accounts.google.com',
        ...(cookie ? { cookie } : {}),
      },
      body: new URLSearchParams(fields).toString(),
    });
  }

  it('is hidden and answers nothing until a web client ID is set', async () => {
    const { env } = makeEnv();
    const providers = await handle(new Request(`${ORIGIN}/auth/providers`), env);
    expect(await providers.json()).toEqual({ apple: true, google: false });
    expect((await handle(new Request(`${ORIGIN}/auth/google/start`), env)).status).toBe(404);
    expect((await handle(googleCallback({ state: 's', id_token: 't' }), env)).status).toBe(404);
  });

  it('starts Google\'s redirect with a fresh state and nonce, and finishes with the API as the web', async () => {
    const { env, apiFetch } = googleEnv(() => Response.json({ jwt: 'google-jwt', user: { id: 'u1' } }));
    expect(await (await handle(new Request(`${ORIGIN}/auth/providers`), env)).json()).toEqual({ apple: true, google: true });

    const start = await handle(new Request(`${ORIGIN}/auth/google/start`), env);
    expect(start.status).toBe(302);
    const location = new URL(start.headers.get('location')!);
    expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(location.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(location.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/auth/google/callback`);
    expect(location.searchParams.get('response_type')).toBe('id_token');
    expect(location.searchParams.get('response_mode')).toBe('form_post');
    const state = location.searchParams.get('state')!;
    const nonce = location.searchParams.get('nonce')!;
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const pending = cookieValue(start, GOOGLE_SIGNIN_COOKIE)!;
    expect(pending).toBe(`${state}.${nonce}`);
    expect(setCookies(start).find((c) => c.startsWith(GOOGLE_SIGNIN_COOKIE))).toContain('SameSite=None');

    const forged = await handle(googleCallback({ state: 'forged', id_token: 't' }, `${GOOGLE_SIGNIN_COOKIE}=${pending}`), env);
    expect(forged.headers.get('location')).toBe('/?signin=failed');
    // Apple's pending cookie never finishes a Google sign-in.
    const crossed = await handle(googleCallback({ state, id_token: 't' }, `${SIGNIN_COOKIE}=${pending}`), env);
    expect(crossed.headers.get('location')).toBe('/?signin=failed');
    expect(apiFetch).not.toHaveBeenCalled();

    const done = await handle(googleCallback({ state, id_token: 'google-id-token' }, `${GOOGLE_SIGNIN_COOKIE}=${pending}`), env);
    expect(done.status).toBe(303);
    expect(done.headers.get('location')).toBe('/');
    expect(cookieValue(done, SESSION_COOKIE)).toBe('google-jwt');
    expect(cookieValue(done, GOOGLE_SIGNIN_COOKIE)).toBe('');
    const sent = apiFetch.mock.calls[0]![0] as Request;
    expect(new URL(sent.url).pathname).toBe('/auth/google');
    expect(await sent.json()).toEqual({ idToken: 'google-id-token', nonce, client: 'web' });
  });

  it('keeps an allowed return path and reports cancellation and refusals', async () => {
    const { env } = googleEnv(() => Response.json({ error: 'google_sign_in_disabled' }, { status: 404 }));
    const start = await handle(new Request(`${ORIGIN}/auth/google/start?return=${encodeURIComponent('/#block')}`), env);
    const pending = cookieValue(start, GOOGLE_SIGNIN_COOKIE)!;
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const cancelled = await handle(googleCallback({ state, error: 'access_denied' }, `${GOOGLE_SIGNIN_COOKIE}=${pending}`), env);
    expect(cancelled.headers.get('location')).toBe('/?signin=cancelled#block');
    const off = await handle(googleCallback({ state, id_token: 't' }, `${GOOGLE_SIGNIN_COOKIE}=${pending}`), env);
    expect(off.headers.get('location')).toBe('/?signin=unavailable#block');
    expect(cookieValue(off, SESSION_COOKIE)).toBeUndefined();
  });
});

describe('Sign in with Apple for the Android app', () => {
  const CHALLENGE = 'c'.repeat(43);

  async function startAndroid(env: GatewayEnv) {
    const response = await handle(new Request(`${ORIGIN}/auth/apple/start?platform=android&code_challenge=${CHALLENGE}`), env);
    const location = new URL(response.headers.get('location')!);
    return { response, pending: cookieValue(response, SIGNIN_COOKIE)!, state: location.searchParams.get('state')!, nonce: location.searchParams.get('nonce')! };
  }

  it('needs a PKCE S256 challenge', async () => {
    const { env } = makeEnv();
    for (const query of ['platform=android', 'platform=android&code_challenge=short']) {
      expect((await handle(new Request(`${ORIGIN}/auth/apple/start?${query}`), env)).status).toBe(400);
    }
  });

  it('asks the API for a handoff code bound to the challenge and sends it to the app, never a session cookie', async () => {
    const { env, apiFetch } = makeEnv(() => Response.json({ handoff_code: 'one-time-code' }));
    const { response, pending, state, nonce } = await startAndroid(env);
    expect(response.status).toBe(302);
    expect(pending).toBe(`${state}.${nonce}.android.${CHALLENGE}`);

    const done = await handle(callback({ state, id_token: 'apple-id-token' }, `${SIGNIN_COOKIE}=${pending}`), env);
    expect(done.status).toBe(303);
    expect(done.headers.get('location')).toBe(`${ANDROID_SIGNED_IN_PATH}?code=one-time-code`);
    expect(cookieValue(done, SESSION_COOKIE)).toBeUndefined();
    expect(cookieValue(done, SIGNIN_COOKIE)).toBe('');
    const sent = apiFetch.mock.calls[0]![0] as Request;
    expect(await sent.json()).toEqual({ identityToken: 'apple-id-token', nonce, handoff_challenge: CHALLENGE });
  });

  it('tells the app when sign-in was cancelled or refused', async () => {
    const { env } = makeEnv(() => Response.json({ error: 'owner_account_deleted' }, { status: 410 }));
    const { pending, state } = await startAndroid(env);
    const cancelled = await handle(callback({ state, error: 'user_cancelled_authorize' }, `${SIGNIN_COOKIE}=${pending}`), env);
    expect(cancelled.headers.get('location')).toBe(`${ANDROID_SIGNED_IN_PATH}?error=cancelled`);
    const refused = await handle(callback({ state, id_token: 't' }, `${SIGNIN_COOKIE}=${pending}`), env);
    expect(refused.headers.get('location')).toBe(`${ANDROID_SIGNED_IN_PATH}?error=unavailable`);
    const forged = await handle(callback({ state: 'forged', id_token: 't' }, `${SIGNIN_COOKIE}=${pending}`), env);
    expect(forged.headers.get('location')).toBe(`${ANDROID_SIGNED_IN_PATH}?error=failed`);
  });

  it('serves a fallback page that never echoes the code and runs only its own script', async () => {
    const { env } = makeEnv();
    const page = await handle(new Request(`${ORIGIN}${ANDROID_SIGNED_IN_PATH}?code=secret-code`), env);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).not.toContain('secret-code');
    const script = /<script>([^<]*)<\/script>/.exec(html)![1]!;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script));
    const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
    expect(page.headers.get('content-security-policy')).toContain(`'sha256-${hash}'`);
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('colors the fallback page with the web design tokens, light and dark', async () => {
    const css = readFileSync(decodeURIComponent(new URL('../src/styles.css', import.meta.url).pathname), 'utf8');
    const block = (start: number) => css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
    const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
    const light = block(css.indexOf(':root'));
    const dark = block(css.indexOf(':root', darkStart));
    for (const [name, value] of Object.entries(FALLBACK_PAGE_TOKENS.light)) expect(light).toContain(`${name}: ${value};`);
    for (const [name, value] of Object.entries(FALLBACK_PAGE_TOKENS.dark)) expect(dark).toContain(`${name}: ${value};`);
    const { env } = makeEnv();
    const html = await (await handle(new Request(`${ORIGIN}${ANDROID_SIGNED_IN_PATH}`), env)).text();
    expect(html).not.toMatch(/(background|color):#/);
    expect(html).toContain('prefers-color-scheme: dark');
  });
});

describe('Digital Asset Links', () => {
  it('serves assetlinks.json only once fingerprints are set', async () => {
    const { env } = makeEnv();
    expect((await handle(new Request(`${ORIGIN}/.well-known/assetlinks.json`), env)).status).toBe(404);
    env.ANDROID_CERT_SHA256 = Array.from({ length: 32 }, () => 'AB').join(':');
    const served = await handle(new Request(`${ORIGIN}/.well-known/assetlinks.json`), env);
    expect(served.status).toBe(200);
    const [link] = await served.json() as { target: { package_name: string } }[];
    expect(link!.target.package_name).toBe('com.nmarkspdx.tresfort');
  });
});

describe('API forwarding', () => {
  const pageHeaders = { cookie: `${SESSION_COOKIE}=${WEB_JWT}; other=1`, 'x-tres-fort-web': '1', 'sec-fetch-site': 'same-origin' };
  const writeHeaders = { ...pageHeaders, origin: ORIGIN, 'content-type': 'application/json' };

  it('adds the bearer from the cookie and forwards only safe headers', async () => {
    const { env, apiFetch } = makeEnv(() => Response.json({ ok: true }, { headers: { 'set-cookie': 'leak=1' } }));
    const response = await handle(new Request(`${ORIGIN}/api/state?since=0`, {
      headers: { ...pageHeaders, accept: 'application/json', 'x-forwarded-for': '1.2.3.4', authorization: 'Bearer spoofed', 'x-tresfort-account': 'reviewed-member' },
    }), env);

    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
    const sent = apiFetch.mock.calls[0]![0] as Request;
    expect(new URL(sent.url).pathname + new URL(sent.url).search).toBe('/api/state?since=0');
    expect(sent.headers.get('authorization')).toBe(`Bearer ${WEB_JWT}`);
    expect(sent.headers.get('x-tresfort-capabilities')).toBe('groups');
    expect(sent.headers.get('x-tresfort-account')).toBe('reviewed-member');
    expect(sent.headers.get('accept')).toBe('application/json');
    expect(sent.headers.get('cookie')).toBeNull();
    expect(sent.headers.get('x-forwarded-for')).toBeNull();
  });

  it('refuses calls without the page header, from another site, or without a session', async () => {
    const { env, apiFetch } = makeEnv();
    const noHeader = await handle(new Request(`${ORIGIN}/api/me`, { headers: { cookie: `${SESSION_COOKIE}=${WEB_JWT}` } }), env);
    expect(noHeader.status).toBe(403);
    const crossSite = await handle(new Request(`${ORIGIN}/api/me`, {
      headers: { ...pageHeaders, 'sec-fetch-site': 'cross-site' },
    }), env);
    expect(crossSite.status).toBe(403);
    const otherOrigin = await handle(new Request(`${ORIGIN}/api/me`, {
      headers: { ...pageHeaders, origin: 'https://evil.example' },
    }), env);
    expect(otherOrigin.status).toBe(403);
    const signedOut = await handle(new Request(`${ORIGIN}/api/me`, { headers: { 'x-tres-fort-web': '1' } }), env);
    expect(signedOut.status).toBe(401);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('allows only the explicit page writes, and never the iPad Station link key', async () => {
    expect(isAllowedWrite('PATCH', '/api/sessions/s1/feedback')).toBe(true);
    expect(isAllowedWrite('POST', '/api/workouts')).toBe(true);
    expect(isAllowedWrite('POST', '/api/workouts/prescribed')).toBe(true);
    expect(isAllowedWrite('PUT', '/api/plan/active')).toBe(true);
    expect(isAllowedWrite('PATCH', '/api/workouts/w1')).toBe(true);
    expect(isAllowedWrite('DELETE', '/api/workouts/w1')).toBe(true);
    expect(isAllowedWrite('POST', '/api/workouts/w1/exercises')).toBe(true);
    expect(isAllowedWrite('PATCH', '/api/workouts/w1/exercises/s1')).toBe(true);
    expect(isAllowedWrite('DELETE', '/api/workouts/w1/exercises/s1')).toBe(true);
    expect(isAllowedWrite('POST', '/api/workouts/w1/exercises/s1/swap')).toBe(true);
    expect(isAllowedWrite('PUT', '/api/workouts/w1/groups')).toBe(true);
    expect(isAllowedWrite('PUT', '/api/plan/schedule')).toBe(true);
    expect(isAllowedWrite('POST', '/api/plan/trips')).toBe(true);
    expect(isAllowedWrite('PATCH', '/api/plan/trips/t1')).toBe(true);
    expect(isAllowedWrite('DELETE', '/api/plan/trips/t1')).toBe(true);
    expect(isAllowedWrite('PUT', '/api/plan/race')).toBe(true);
    expect(isAllowedWrite('DELETE', '/api/plan/race')).toBe(true);
    expect(isAllowedWrite('PUT', '/api/plan/program')).toBe(true);
    expect(isAllowedWrite('DELETE', '/api/plan/program')).toBe(true);
    expect(isAllowedWrite('PUT', '/api/calendar/2026-11-03')).toBe(true);
    expect(isAllowedWrite('POST', '/api/calendar/2026-11-03/move')).toBe(true);
    expect(isAllowedWrite('POST', `/api/coach-requests/${'a'.repeat(64)}`)).toBe(true);
    expect(isAllowedWrite('POST', '/api/coach-requests/short')).toBe(false);
    expect(isAllowedWrite('DELETE', `/api/coach-requests/${'a'.repeat(64)}`)).toBe(false);
    // Settings → Connections and AI coach.
    expect(isAllowedWrite('PATCH', '/api/me/integrations/intervals')).toBe(true);
    expect(isAllowedWrite('POST', '/api/me/integrations/intervals/sync')).toBe(true);
    expect(isAllowedWrite('DELETE', '/api/me/whoop')).toBe(true);
    expect(isAllowedWrite('POST', '/api/me/whoop/sync')).toBe(true);
    expect(isAllowedWrite('PATCH', '/api/me/health-sharing')).toBe(true);
    expect(isAllowedWrite('DELETE', '/api/me/coach-grants/g1')).toBe(true);
    expect(isAllowedWrite('DELETE', '/api/me/coach-grants')).toBe(true);
    expect(isAllowedWrite('DELETE', '/api/me/garmin')).toBe(false);
    expect(isAllowedWrite('POST', '/api/me/mcp-passphrase')).toBe(false);

    const { env, apiFetch } = makeEnv();
    for (const [method, path] of [
      ['PUT', '/api/workouts'],
      ['PUT', '/api/workouts/prescribed'],
      ['POST', '/api/workouts/prescribed/extra'],
      ['DELETE', '/api/me'],
      ['POST', '/api/sessions'],
      ['POST', '/api/sessions/s1/sets'],
      ['PATCH', '/api/sessions/s1'],
      ['DELETE', '/api/sessions/s1'],
      ['POST', '/api/sessions/s1/feedback'],
      ['PUT', '/api/sessions/s1/feedback'],
      ['DELETE', '/api/sessions/s1/feedback'],
      ['PATCH', '/api/sessions/s1/feedback/extra'],
      ['PATCH', '/api/sessions//feedback'],
      ['PATCH', '/api/sets/set1'],
      ['DELETE', '/api/sets/set1'],
      ['PATCH', '/api/me/profile'],
      ['POST', '/api/groups/join'],
      ['POST', '/api/groups'],
      ['PUT', '/api/workouts/w1/groups/g1'],
      ['DELETE', '/api/workouts/w1/groups'],
      ['POST', '/api/plan/history/3/restore'],
      ['DELETE', '/api/calendar/2026-11-03'],
      ['PUT', '/api/plan/trips'],
      ['POST', '/api/plan/race'],
      ['PUT', '/api/plan/race/x'],
      ['POST', '/api/plan/program'],
      ['POST', '/api/plan/program/build'],
      ['POST', '/api/workouts/w1/exercises/s1'],
      ['PATCH', '/api/workouts/w1/extra/segment'],
    ] as const) {
      const response = await handle(new Request(`${ORIGIN}${path}`, { method, headers: writeHeaders, body: '{}' }), env);
      expect(response.status, `${method} ${path}`).toBe(405);
    }
    const key = await handle(new Request(`${ORIGIN}/api/me/station-link-key`, { headers: pageHeaders }), env);
    expect(key.status).toBe(404);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('forwards exact feedback body and account guard without enabling generic session write headers', async () => {
    const body = JSON.stringify({ expected_attempt: 0, notes: 'Reviewed note', perceived_fatigue: 6,
      expected_feedback: { notes: null, perceived_fatigue: 17 } });
    const { env, apiFetch } = makeEnv(() => Response.json({ id: 's1' }));
    const response = await handle(new Request(`${ORIGIN}/api/sessions/s1/feedback`, {
      method: 'PATCH', body, headers: { ...writeHeaders, 'x-tresfort-account': 'member-a', 'x-tresfort-write-protocol': 'attempt-v1' },
    }), env);
    expect(response.status).toBe(200);
    const forwarded = apiFetch.mock.calls[0]![0];
    expect(forwarded.method).toBe('PATCH');
    expect(new URL(forwarded.url).pathname).toBe('/api/sessions/s1/feedback');
    expect(forwarded.headers.get('x-tresfort-account')).toBe('member-a');
    expect(forwarded.headers.get('x-tresfort-write-protocol')).toBeNull();
    expect(await forwarded.text()).toBe(body);
  });

  it('forwards an allowed write with its JSON body', async () => {
    const { env, apiFetch } = makeEnv(() => Response.json({ id: 'slot-1' }, { status: 201 }));
    const body = JSON.stringify({ exercise: 'Bench Press', target_sets: 3, target_reps: 5, expected_version: 4 });
    const response = await handle(new Request(`${ORIGIN}/api/workouts/w1/exercises`, {
      method: 'POST', headers: writeHeaders, body,
    }), env);

    expect(response.status).toBe(201);
    const sent = apiFetch.mock.calls[0]![0] as Request;
    expect(sent.method).toBe('POST');
    expect(new URL(sent.url).pathname).toBe('/api/workouts/w1/exercises');
    expect(sent.headers.get('content-type')).toBe('application/json');
    expect(sent.headers.get('authorization')).toBe(`Bearer ${WEB_JWT}`);
    expect(await sent.text()).toBe(body);

    const removed = await handle(new Request(`${ORIGIN}/api/workouts/w1/exercises/s1?expected_version=5`, {
      method: 'DELETE', headers: { ...pageHeaders, origin: ORIGIN },
    }), env);
    expect(removed.status).toBe(201);
    const deleted = apiFetch.mock.calls[1]![0] as Request;
    expect(deleted.method).toBe('DELETE');
    expect(new URL(deleted.url).search).toBe('?expected_version=5');
  });

  it('forwards starting and finishing an intervals.icu or WHOOP connection to the API, under write checks', async () => {
    const { env, apiFetch } = makeEnv(() => Response.json({ authorize_url: 'https://intervals.icu/oauth/authorize?state=web.x' }));
    for (const [path, upstream] of [
      ['/connect/intervals/start', '/auth/intervals/start'],
      ['/connect/intervals/finish', '/auth/intervals/finish'],
      ['/connect/whoop/start', '/auth/whoop/start'],
      ['/connect/whoop/finish', '/auth/whoop/finish'],
    ] as const) {
      const response = await handle(new Request(`${ORIGIN}${path}?ignored=1`, { method: 'POST',
        headers: { ...writeHeaders, 'x-tresfort-account': 'member-1' }, body: '{"completion":"c"}' }), env);
      expect(response.status, path).toBe(200);
      const sent = apiFetch.mock.calls.at(-1)![0] as Request;
      expect(new URL(sent.url).pathname + new URL(sent.url).search).toBe(upstream);
      expect(sent.headers.get('authorization')).toBe(`Bearer ${WEB_JWT}`);
      // The tab's account goes along, so the API refuses a switched session.
      expect(sent.headers.get('x-tresfort-account')).toBe('member-1');
      expect(await sent.text()).toBe('{"completion":"c"}');
    }
    const calls = apiFetch.mock.calls.length;
    for (const [method, path, headers] of [
      ['POST', '/connect/garmin/start', writeHeaders],
      ['GET', '/connect/intervals/start', pageHeaders],
      ['POST', '/connect/intervals/callback', writeHeaders],
      ['POST', '/connect/intervals/start', { ...writeHeaders, origin: 'https://evil.example' }],
      ['POST', '/connect/whoop/start', { ...writeHeaders, 'x-tres-fort-web': '' }],
    ] as const) {
      const response = await handle(new Request(`${ORIGIN}${path}`, { method, headers, ...(method === 'POST' ? { body: '{}' } : {}) }), env);
      expect([403, 404], `${method} ${path}`).toContain(response.status);
    }
    expect(apiFetch.mock.calls.length).toBe(calls);
  });

  it('requires the page origin, the page header and a JSON body on writes', async () => {
    const { env, apiFetch } = makeEnv();
    const path = `${ORIGIN}/api/workouts`;
    const noOrigin = await handle(new Request(path, {
      method: 'POST', headers: { ...pageHeaders, 'content-type': 'application/json' }, body: '{}',
    }), env);
    expect(noOrigin.status).toBe(403);
    const otherOrigin = await handle(new Request(path, {
      method: 'POST', headers: { ...writeHeaders, origin: 'https://evil.example' }, body: '{}',
    }), env);
    expect(otherOrigin.status).toBe(403);
    const noPageHeader = await handle(new Request(path, {
      method: 'POST', headers: { ...writeHeaders, 'x-tres-fort-web': '' }, body: '{}',
    }), env);
    expect(noPageHeader.status).toBe(403);
    const form = await handle(new Request(path, {
      method: 'POST', headers: { ...writeHeaders, 'content-type': 'text/plain' }, body: '{}',
    }), env);
    expect(form.status).toBe(415);
    const huge = await handle(new Request(path, {
      method: 'POST', headers: writeHeaders, body: JSON.stringify({ name: 'x'.repeat(70 * 1024) }),
    }), env);
    expect(huge.status).toBe(413);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('signs out a session from before web sign-ins were marked', async () => {
    expect(isWebSession(WEB_JWT)).toBe(true);
    expect(isWebSession(APP_JWT)).toBe(false);
    expect(isWebSession('not-a-jwt')).toBe(false);
    expect(isWebSession('a.!!!.c')).toBe(false);

    const { env, apiFetch } = makeEnv();
    const response = await handle(new Request(`${ORIGIN}/api/me`, {
      headers: { ...pageHeaders, cookie: `${SESSION_COOKIE}=${APP_JWT}` },
    }), env);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'signed_out' });
    expect(cookieValue(response, SESSION_COOKIE)).toBe('');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('clears the session cookie when the API no longer accepts it', async () => {
    const { env } = makeEnv(() => Response.json({ error: 'invalid_token' }, { status: 401 }));
    const response = await handle(new Request(`${ORIGIN}/api/me`, { headers: pageHeaders }), env);
    expect(response.status).toBe(401);
    expect(cookieValue(response, SESSION_COOKIE)).toBe('');
  });

  it('serves everything else from the static assets', async () => {
    const { env, assetFetch, apiFetch } = makeEnv();
    const response = await handle(new Request(`${ORIGIN}/calendar`), env);
    expect(response.status).toBe(200);
    expect(assetFetch).toHaveBeenCalledOnce();
    expect(apiFetch).not.toHaveBeenCalled();
    const unknownAuth = await handle(new Request(`${ORIGIN}/auth/whatever`), env);
    expect(unknownAuth.status).toBe(404);
  });
});

describe('Apple Maps token', () => {
  const pageHeaders = { cookie: `${SESSION_COOKIE}=${WEB_JWT}`, 'x-tres-fort-web': '1', 'sec-fetch-site': 'same-origin' };
  const tokenRequest = (headers: Record<string, string>, method = 'GET') =>
    new Request(`${ORIGIN}/maps/token`, { method, headers });

  it('gives a signed-in page of this site the MapKit JS token once the API accepts its session', async () => {
    const { env, apiFetch, assetFetch } = makeEnv(() => Response.json({ id: 'user-1' }));
    env.MAPKIT_TOKEN = 'mapkit-token';
    const response = await handle(tokenRequest(pageHeaders), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ token: 'mapkit-token' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    const [check] = apiFetch.mock.calls[0]!;
    expect(new URL(check.url).pathname).toBe('/api/me');
    expect(check.method).toBe('GET');
    expect(check.headers.get('authorization')).toBe(`Bearer ${WEB_JWT}`);
    expect(assetFetch).not.toHaveBeenCalled();
  });

  it('refuses a session the API does not accept, such as a forged or expired cookie', async () => {
    const forged = fakeJwt({ sub: 'someone', client: 'web', exp: 1 });
    const { env } = makeEnv(() => Response.json({ error: 'invalid_token' }, { status: 401 }));
    env.MAPKIT_TOKEN = 'mapkit-token';
    const response = await handle(tokenRequest({ ...pageHeaders, cookie: `${SESSION_COOKIE}=${forged}` }), env);
    expect(response.status).toBe(401);
    expect(cookieValue(response, SESSION_COOKIE)).toBe('');
    expect(JSON.stringify(await response.json())).not.toContain('mapkit-token');
    const { env: down } = makeEnv(() => Response.json({ error: 'boom' }, { status: 500 }));
    down.MAPKIT_TOKEN = 'mapkit-token';
    const failed = await handle(tokenRequest(pageHeaders), down);
    expect(failed.status).toBe(502);
    expect(JSON.stringify(await failed.json())).not.toContain('mapkit-token');
  });

  it('says maps are not set up when the site has no token', async () => {
    const { env } = makeEnv();
    const response = await handle(tokenRequest(pageHeaders), env);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_configured' });
  });

  it('refuses other sites, calls without the page header, and signed-out or app sessions', async () => {
    const { env, apiFetch } = makeEnv();
    env.MAPKIT_TOKEN = 'mapkit-token';
    const crossSite = await handle(tokenRequest({ ...pageHeaders, 'sec-fetch-site': 'cross-site' }), env);
    expect(crossSite.status).toBe(403);
    const otherOrigin = await handle(tokenRequest({ ...pageHeaders, origin: 'https://evil.example' }), env);
    expect(otherOrigin.status).toBe(403);
    const { 'x-tres-fort-web': _header, ...withoutHeader } = pageHeaders;
    expect((await handle(tokenRequest(withoutHeader), env)).status).toBe(403);
    const { cookie: _cookie, ...signedOut } = pageHeaders;
    expect((await handle(tokenRequest(signedOut), env)).status).toBe(401);
    const appSession = await handle(tokenRequest({ ...pageHeaders, cookie: `${SESSION_COOKIE}=${APP_JWT}` }), env);
    expect(appSession.status).toBe(401);
    expect(cookieValue(appSession, SESSION_COOKIE)).toBe('');
    for (const response of [crossSite, otherOrigin, appSession]) {
      expect(JSON.stringify(await response.json())).not.toContain('mapkit-token');
    }
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('answers nothing else under /maps', async () => {
    const { env, assetFetch } = makeEnv();
    env.MAPKIT_TOKEN = 'mapkit-token';
    expect((await handle(tokenRequest({ ...pageHeaders, origin: ORIGIN }, 'POST'), env)).status).toBe(404);
    expect((await handle(new Request(`${ORIGIN}/maps/other`, { headers: pageHeaders }), env)).status).toBe(404);
    expect(assetFetch).not.toHaveBeenCalled();
  });
});
