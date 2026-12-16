/**
 * Same-origin gateway for the Tres Fort web app (docs/plans/web-app).
 *
 * Apple and Google web sign-ins finish here. The gateway keeps the app JWT
 * in an HttpOnly cookie and forwards `/api/*` to the API Worker with the
 * bearer added. A signed-in page adds a sign-in through the same redirects
 * in link mode, and lists or removes them at `/account/sign-ins`.
 * `/maps/token` hands a signed-in page the site's MapKit JS token for the
 * route map.
 */

export interface Fetchable {
  fetch(request: Request): Promise<Response>;
}

export interface GatewayEnv {
  /** Static assets (the built single-page app). */
  ASSETS: Fetchable;
  /** The API Worker (`tres-fort`) over a service binding. */
  API: Fetchable;
  /** Sign in with Apple Services ID (client_id for the web). */
  APPLE_WEB_SERVICES_ID: string;
  /**
   * Google OAuth web client ID (public). Unset hides Sign in with Google; the
   * API must also list it in GOOGLE_CLIENT_IDS.
   */
  GOOGLE_WEB_CLIENT_ID?: string;
  /** The public origin, e.g. https://app.tresfort.app. */
  WEB_ORIGIN: string;
  /** Local development only: enables /auth/dev through the API's dev sign-in. */
  DEV_AUTH_SECRET?: string;
  /**
   * The MapKit JS token for Apple Maps under recorded routes, restricted to
   * this site's domain (`wrangler secret put MAPKIT_TOKEN`). Without it the
   * page draws a route's shape without a map.
   */
  MAPKIT_TOKEN?: string;
}

export const SESSION_COOKIE = '__Host-tf_session';
export const SIGNIN_COOKIE = '__Host-tf_siwa';
export const GOOGLE_SIGNIN_COOKIE = '__Host-tf_gsi';
const LINK_MARK = 'link';
const CREATE_MARK = 'create';
/** Where Settings shows sign-ins, and where a link attempt reports back. */
export const SIGN_IN_SETTINGS = '/#settings/sign-in';
const ACCOUNT_ID = /^[A-Za-z0-9-]{1,64}$/;
/** Matches the API's app JWT lifetime (APP_JWT_TTL_SECONDS). */
export const SESSION_MAX_AGE = 60 * 60 * 24 * 60;
const SIGNIN_MAX_AGE = 60 * 10;
const APPLE_AUTHORIZE = 'https://appleid.apple.com/auth/authorize';
const GOOGLE_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const API_ORIGIN = 'https://api.tres-fort.internal';
/** Header the page sends on every API call; a cross-site form cannot set it. */
export const WEB_HEADER = 'x-tres-fort-web';

/** Reads pass for any API path except the blocked ones below. */
const READ_METHODS = new Set(['GET', 'HEAD']);
/** API paths the web has no use for and should never reach. */
const BLOCKED_API_PATHS = new Set(['/api/me/station-link-key']);
/** Request headers passed through to the API; everything else is dropped. */
const FORWARDED_HEADERS = ['accept', 'content-type', 'if-none-match', 'x-tresfort-account'];
/** Plan edits are small JSON documents. */
const MAX_WRITE_BYTES = 64 * 1024;

const SEGMENT = '[^/]+';
/**
 * The writes the web may make, one per screen action. Everything else (sets,
 * session lifecycle, account, member groups) is refused here, so a bug or an
 * injected script on the page cannot reach it through the session.
 * Connecting intervals.icu or WHOOP goes through `/connect/*` below.
 */
const WRITE_ROUTES: { method: string; path: RegExp }[] = [
  { method: 'POST', path: /^\/api\/buddies$/ },
  { method: 'POST', path: /^\/api\/buddies\/preview$/ },
  // Activity → Routes: immutable courses, the member's own history checks,
  // and explicit group publication/participation. Group membership stays blocked.
  { method: 'POST', path: /^\/api\/route-records$/ },
  { method: 'DELETE', path: new RegExp(`^/api/route-records/${SEGMENT}$`) },
  { method: 'POST', path: new RegExp(`^/api/route-records/${SEGMENT}/refresh$`) },
  { method: 'PUT', path: new RegExp(`^/api/route-records/${SEGMENT}/groups/${SEGMENT}$`) },
  { method: 'PUT', path: new RegExp(`^/api/route-records/${SEGMENT}/groups/${SEGMENT}/participation$`) },
  { method: 'PUT', path: new RegExp(`^/api/route-records/${SEGMENT}/attempts/${SEGMENT}$`) },
  // Feedback on an already completed exact session; lifecycle and set writes stay blocked.
  { method: 'PATCH', path: new RegExp(`^/api/sessions/${SEGMENT}/feedback$`) },
  { method: 'PUT', path: /^\/api\/plan\/active$/ },
  { method: 'POST', path: /^\/api\/workouts$/ },
  { method: 'POST', path: /^\/api\/workouts\/prescribed$/ },
  { method: 'PATCH', path: new RegExp(`^/api/workouts/${SEGMENT}$`) },
  { method: 'DELETE', path: new RegExp(`^/api/workouts/${SEGMENT}$`) },
  { method: 'POST', path: new RegExp(`^/api/workouts/${SEGMENT}/exercises$`) },
  { method: 'PATCH', path: new RegExp(`^/api/workouts/${SEGMENT}/exercises/${SEGMENT}$`) },
  { method: 'DELETE', path: new RegExp(`^/api/workouts/${SEGMENT}/exercises/${SEGMENT}$`) },
  { method: 'POST', path: new RegExp(`^/api/workouts/${SEGMENT}/exercises/${SEGMENT}/swap$`) },
  { method: 'PUT', path: new RegExp(`^/api/workouts/${SEGMENT}/groups$`) },
  { method: 'PUT', path: /^\/api\/plan\/schedule$/ },
  { method: 'PUT', path: /^\/api\/plan\/race$/ },
  { method: 'DELETE', path: /^\/api\/plan\/race$/ },
  // A block of weeks, designed on the Block page (progressive-plans P4).
  { method: 'PUT', path: /^\/api\/plan\/program$/ },
  { method: 'DELETE', path: /^\/api\/plan\/program$/ },
  { method: 'POST', path: /^\/api\/plan\/trips$/ },
  { method: 'PATCH', path: new RegExp(`^/api/plan/trips/${SEGMENT}$`) },
  { method: 'DELETE', path: new RegExp(`^/api/plan/trips/${SEGMENT}$`) },
  { method: 'PUT', path: new RegExp(`^/api/calendar/${SEGMENT}$`) },
  { method: 'POST', path: new RegExp(`^/api/calendar/${SEGMENT}/move$`) },
  // Allow or deny an AI app's connection request on /coach/authorize. The ID
  // comes from that app's OAuth sign-in page; the API binds the decision to
  // this session's member (src/oauth.ts).
  { method: 'POST', path: /^\/api\/coach-requests\/[a-f0-9]{64}$/ },
  // Settings → Connections: sync now and disconnect intervals.icu (all nulls)
  // and WHOOP, and the Apple Health group-sharing switch.
  { method: 'PATCH', path: /^\/api\/me\/integrations\/intervals$/ },
  { method: 'POST', path: /^\/api\/me\/integrations\/intervals\/sync$/ },
  { method: 'DELETE', path: /^\/api\/me\/whoop$/ },
  { method: 'POST', path: /^\/api\/me\/whoop\/sync$/ },
  { method: 'PATCH', path: /^\/api\/me\/health-sharing$/ },
  // Settings → AI coach: remove one AI app's access, or all of them.
  { method: 'DELETE', path: new RegExp(`^/api/me/coach-grants/${SEGMENT}$`) },
  { method: 'DELETE', path: /^\/api\/me\/coach-grants$/ },
];

/**
 * Starting and finishing a provider connection from Settings → Connections.
 * The page calls `/connect/<provider>/<step>`; the gateway forwards it to the
 * API's `/auth/<provider>/<step>` with the session's bearer, under the same
 * checks as a write. The API marks a web sign-in's attempt so the provider
 * sends the browser back to this site, and only this session can finish it.
 * Garmin is not here until it opens to members.
 */
const CONNECT_ROUTE = /^\/connect\/(intervals|whoop)\/(start|finish)$/;

/**
 * Sign in may return to an AI app's connection request or the block planner
 * opened from the iPhone. Keep destinations explicit, never arbitrary URLs.
 */
const RETURN_PATH = /^\/coach\/authorize\?request=[a-f0-9]{64}$/;

export function safeReturnPath(value: string | null): string | null {
  return value !== null && (value === '/#block' || RETURN_PATH.test(value)) ? value : null;
}

export function isAllowedWrite(method: string, path: string): boolean {
  return WRITE_ROUTES.some((route) => route.method === method && route.path.test(path));
}

export async function handle(request: Request, env: GatewayEnv): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/auth/apple/start' && request.method === 'GET') {
    if (url.searchParams.get(LINK_MARK) === '1') return startLink(request, env, 'apple');
    return startAppleSignIn(env, safeReturnPath(url.searchParams.get('return')));
  }
  if (path === '/auth/apple/callback' && request.method === 'POST') return finishAppleSignIn(request, env);
  if (path === '/auth/apple/link' && request.method === 'POST') return finishLink(request, env, 'apple');
  if (path === '/auth/providers' && request.method === 'GET') return json({ apple: true, google: !!env.GOOGLE_WEB_CLIENT_ID }, 200);
  if (path === '/auth/google/start' && request.method === 'GET' && env.GOOGLE_WEB_CLIENT_ID) {
    if (url.searchParams.get(LINK_MARK) === '1') return startLink(request, env, 'google');
    return startGoogleSignIn(env, env.GOOGLE_WEB_CLIENT_ID, safeReturnPath(url.searchParams.get('return')),
      url.searchParams.get(CREATE_MARK) === '1');
  }
  if (path === '/auth/google/callback' && request.method === 'POST' && env.GOOGLE_WEB_CLIENT_ID) return finishGoogleSignIn(request, env);
  if (path === '/auth/google/link' && request.method === 'POST' && env.GOOGLE_WEB_CLIENT_ID) return finishLink(request, env, 'google');
  if (path === '/auth/signout' && request.method === 'POST') return signOut(request, env);
  if (path === '/auth/dev' && request.method === 'POST' && env.DEV_AUTH_SECRET) return devSignIn(request, env);
  if (path.startsWith('/auth/')) return json({ error: 'not_found' }, 404);
  if (path === '/maps/token' && request.method === 'GET') return mapsToken(request, env);
  if (path.startsWith('/maps/')) return json({ error: 'not_found' }, 404);
  if (path === '/account/sign-ins' && request.method === 'GET') return forwardToApi(request, env, url, '/auth/identities');
  if (path === '/account/sign-ins/google' && request.method === 'DELETE') return forwardToApi(request, env, url, '/auth/identities/google');
  if (path.startsWith('/account/')) return json({ error: 'not_found' }, 404);
  const connect = CONNECT_ROUTE.exec(path);
  if (connect && request.method === 'POST') return forwardToApi(request, env, url, `/auth/${connect[1]}/${connect[2]}`);
  if (path.startsWith('/connect/')) return json({ error: 'not_found' }, 404);
  if (path === '/api' || path.startsWith('/api/')) return forwardToApi(request, env, url);
  return env.ASSETS.fetch(request);
}

// ---- Sign in with Apple -----------------------------------------------------

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function callbackUrl(env: GatewayEnv): string {
  return `${env.WEB_ORIGIN}/auth/apple/callback`;
}

function appleAuthorizeUrl(env: GatewayEnv, state: string, nonce: string): string {
  const authorize = new URL(APPLE_AUTHORIZE);
  authorize.search = new URLSearchParams({
    client_id: env.APPLE_WEB_SERVICES_ID,
    redirect_uri: callbackUrl(env),
    response_type: 'code id_token',
    response_mode: 'form_post',
    scope: 'name email',
    state,
    nonce,
  }).toString();
  return authorize.toString();
}

function startAppleSignIn(env: GatewayEnv, returnPath: string | null): Response {
  const state = randomToken();
  const nonce = randomToken();
  // Apple posts the result back cross-site, so this short-lived cookie must be
  // SameSite=None to return with that POST. It holds only the random state
  // and nonce for this one attempt, plus the allowed page to return to.
  const pending = returnPath ? `${state}.${nonce}.${base64UrlEncode(returnPath)}` : `${state}.${nonce}`;
  return redirectWithPending(appleAuthorizeUrl(env, state, nonce), SIGNIN_COOKIE, pending);
}

function redirectWithPending(location: string, cookieName: string, pending: string): Response {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  headers.append('set-cookie', cookie(cookieName, pending, SIGNIN_MAX_AGE, 'None'));
  return new Response(null, { status: 302, headers });
}

function fullNameFrom(rawUser: unknown): string | undefined {
  if (typeof rawUser !== 'string') return undefined;
  try {
    const parsed = JSON.parse(rawUser) as { name?: { firstName?: unknown; lastName?: unknown } };
    const parts = [parsed.name?.firstName, parsed.name?.lastName]
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      .map((part) => part.trim());
    return parts.length ? parts.join(' ').slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}

async function finishAppleSignIn(request: Request, env: GatewayEnv): Promise<Response> {
  const pending = readCookie(request, SIGNIN_COOKIE);
  const clearPending = cookie(SIGNIN_COOKIE, '', 0, 'None');
  const parts = (pending ?? '').split('.');
  const [expectedState, nonce, encodedReturn] = parts;
  // A signed-in page adding Apple continues on this site, where its session
  // cookie is sent (finishLink).
  if (parts.length === 4 && parts[2] === LINK_MARK) return continueLink(request, 'apple', expectedState, nonce);
  // Back to the allowed destination that started this sign-in, if any.
  const returnPath = safeReturnPath(encodedReturn ? base64UrlDecode(encodedReturn) : null);
  const redirectHome = (problem: string | null, cookies: string[]) => redirectAfterSignIn(returnPath, problem, cookies);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return redirectHome('failed', [clearPending]);
  }
  const state = form.get('state');
  if (!expectedState || !nonce || typeof state !== 'string' || !sameText(state, expectedState)) {
    return redirectHome('failed', [clearPending]);
  }
  if (form.get('error')) return redirectHome('cancelled', [clearPending]);
  const identityToken = form.get('id_token');
  if (typeof identityToken !== 'string' || identityToken.length === 0) {
    return redirectHome('failed', [clearPending]);
  }

  const fullName = fullNameFrom(form.get('user'));
  const apiResponse = await env.API.fetch(new Request(`${API_ORIGIN}/auth/apple`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ identityToken, nonce, ...(fullName ? { fullName } : {}) }),
  }));
  if (!apiResponse.ok) {
    const reason = apiResponse.status === 410 || apiResponse.status === 409 ? 'unavailable' : 'failed';
    return redirectHome(reason, [clearPending]);
  }
  const body = (await apiResponse.json().catch(() => null)) as { jwt?: unknown } | null;
  if (!body || typeof body.jwt !== 'string' || body.jwt.length === 0) {
    return redirectHome('failed', [clearPending]);
  }
  return redirectHome(null, [clearPending, cookie(SESSION_COOKIE, body.jwt, SESSION_MAX_AGE, 'Lax')]);
}

// ---- Sign in with Google ----------------------------------------------------

function googleCallbackUrl(env: GatewayEnv): string {
  return `${env.WEB_ORIGIN}/auth/google/callback`;
}

/**
 * Google's OpenID Connect redirect, posting an ID token back like Apple
 * does. The same short-lived state and nonce cookie guards the return; the
 * API verifies the token, its audience and the nonce (`POST /auth/google`).
 */
function googleAuthorizeUrl(env: GatewayEnv, clientId: string, state: string, nonce: string): string {
  const authorize = new URL(GOOGLE_AUTHORIZE);
  authorize.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: googleCallbackUrl(env),
    response_type: 'id_token',
    response_mode: 'form_post',
    scope: 'openid email profile',
    prompt: 'select_account',
    state,
    nonce,
  }).toString();
  return authorize.toString();
}

/**
 * `create` is the member's choice of a new account after Google found none
 * (`?signin=no_account`); without it the API never creates one, so a member
 * who meant an Apple account links Google there instead.
 */
function startGoogleSignIn(env: GatewayEnv, clientId: string, returnPath: string | null, create: boolean): Response {
  const state = randomToken();
  const nonce = randomToken();
  const marks = [state, nonce, ...(create ? [CREATE_MARK] : []), ...(returnPath ? [base64UrlEncode(returnPath)] : [])];
  return redirectWithPending(googleAuthorizeUrl(env, clientId, state, nonce), GOOGLE_SIGNIN_COOKIE, marks.join('.'));
}

async function finishGoogleSignIn(request: Request, env: GatewayEnv): Promise<Response> {
  const pending = readCookie(request, GOOGLE_SIGNIN_COOKIE);
  const clearPending = cookie(GOOGLE_SIGNIN_COOKIE, '', 0, 'None');
  const parts = (pending ?? '').split('.');
  const [expectedState, nonce] = parts;
  if (parts.length === 4 && parts[2] === LINK_MARK) return continueLink(request, 'google', expectedState, nonce);
  const create = parts[2] === CREATE_MARK;
  const encodedReturn = create ? parts[3] : parts[2];
  const returnPath = safeReturnPath(encodedReturn ? base64UrlDecode(encodedReturn) : null);
  const finish = (problem: string | null, cookies: string[]) => redirectAfterSignIn(returnPath, problem, cookies);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return finish('failed', [clearPending]);
  }
  const state = form.get('state');
  if (!expectedState || !nonce || typeof state !== 'string' || !sameText(state, expectedState)) {
    return finish('failed', [clearPending]);
  }
  if (form.get('error')) return finish('cancelled', [clearPending]);
  const idToken = form.get('id_token');
  if (typeof idToken !== 'string' || idToken.length === 0) return finish('failed', [clearPending]);

  const apiResponse = await env.API.fetch(new Request(`${API_ORIGIN}/auth/google`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ idToken, nonce, client: 'web', ...(create ? { create: true } : {}) }),
  }));
  if (!apiResponse.ok) {
    // 404 no_account: no account uses this Google account yet, and the page
    // asks whether to make one. Other 404: Google sign-in is off at the API;
    // 409: the account is being deleted.
    const error = ((await apiResponse.json().catch(() => null)) as { error?: unknown } | null)?.error;
    if (apiResponse.status === 404 && error === 'no_account') return finish('no_account', [clearPending]);
    const reason = apiResponse.status === 404 || apiResponse.status === 409 ? 'unavailable' : 'failed';
    return finish(reason, [clearPending]);
  }
  const body = (await apiResponse.json().catch(() => null)) as { jwt?: unknown } | null;
  if (!body || typeof body.jwt !== 'string' || body.jwt.length === 0) return finish('failed', [clearPending]);
  return finish(null, [clearPending, cookie(SESSION_COOKIE, body.jwt, SESSION_MAX_AGE, 'Lax')]);
}

// ---- Adding a sign-in to the signed-in account ------------------------------

type LinkProvider = 'apple' | 'google';

function pendingCookieFor(provider: LinkProvider): string {
  return provider === 'apple' ? SIGNIN_COOKIE : GOOGLE_SIGNIN_COOKIE;
}

/** The web session's JWT and the account it names, or null when signed out. */
function webSession(request: Request): { jwt: string; accountId: string } | null {
  const jwt = readCookie(request, SESSION_COOKIE);
  if (!jwt || !isWebSession(jwt)) return null;
  const accountId = jwtClaims(jwt)?.sub;
  return typeof accountId === 'string' && ACCOUNT_ID.test(accountId) ? { jwt, accountId } : null;
}

/**
 * Settings → Sign-in methods. The provider's redirect starts from the
 * signed-in page; the pending cookie also names the account that started it,
 * so the sign-in is only ever added to that account.
 */
function startLink(request: Request, env: GatewayEnv, provider: LinkProvider): Response {
  const session = webSession(request);
  if (!session) return redirectAfterSignIn(null, 'failed', []);
  const state = randomToken();
  const nonce = randomToken();
  const location = provider === 'apple'
    ? appleAuthorizeUrl(env, state, nonce)
    : googleAuthorizeUrl(env, env.GOOGLE_WEB_CLIENT_ID!, state, nonce);
  return redirectWithPending(location, pendingCookieFor(provider), `${state}.${nonce}.${LINK_MARK}.${session.accountId}`);
}

function linkResult(query: string, cookies: string[]): Response {
  const headers = new Headers({ location: `${SIGN_IN_SETTINGS}?${query}`, 'cache-control': 'no-store' });
  for (const value of cookies) headers.append('set-cookie', value);
  return new Response(null, { status: 303, headers });
}

/**
 * The provider posts back cross-site, so the Lax session cookie isn't sent
 * with its callback. This page posts the same answer once more from this
 * site, which sends it, to /auth/<provider>/link. The pending cookie stays
 * until then; only its state and nonce let the answer be used.
 */
async function continueLink(request: Request, provider: LinkProvider, expectedState: string | undefined, nonce: string | undefined): Promise<Response> {
  const clearPending = cookie(pendingCookieFor(provider), '', 0, 'None');
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return linkResult('link=failed', [clearPending]);
  }
  const state = form.get('state');
  if (!expectedState || !nonce || typeof state !== 'string' || !sameText(state, expectedState)) {
    return linkResult('link=failed', [clearPending]);
  }
  if (form.get('error')) return linkResult('link=cancelled', [clearPending]);
  const idToken = form.get('id_token');
  if (typeof idToken !== 'string' || idToken.length === 0) return linkResult('link=failed', [clearPending]);
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin"><meta name="color-scheme" content="light dark"><title>Très Fort</title>
<style>:root{${tokenBlock(LINK_PAGE_TOKENS.light)}}
@media (prefers-color-scheme: dark){:root{${tokenBlock(LINK_PAGE_TOKENS.dark)}}}
body{font-family:system-ui,sans-serif;margin:0;padding:48px 16px;text-align:center;background:var(--bg);color:var(--text)}
p{color:var(--muted)}
button{margin-top:24px;padding:14px 24px;border:0;border-radius:12px;background:var(--signal-fill);color:var(--on-signal);font:inherit;font-weight:600}</style>
</head><body><h1>Très Fort</h1><p>Adding this sign-in to your account…</p>
<form id="f" method="post" action="/auth/${provider}/link">
<input type="hidden" name="state" value="${escapeHtml(state)}"><input type="hidden" name="id_token" value="${escapeHtml(idToken)}">
<noscript><button type="submit">Continue</button></noscript></form>
<script>${LINK_PAGE_SCRIPT}</script>
</body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      // Not no-referrer: under it a browser sends `Origin: null` with the
      // form's POST, and finishLink requires this site's Origin. The page's
      // own address holds nothing secret.
      'referrer-policy': 'same-origin',
      // The hash is of LINK_PAGE_SCRIPT; change them together.
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src '${LINK_PAGE_SCRIPT_HASH}'; form-action 'self'; frame-ancestors 'none'`,
    },
  });
}

/**
 * The web design tokens the link page uses, light then dark, copied from
 * web/src/styles.css (the gateway can't load the app's hashed stylesheet).
 * web/test/gateway.test.ts fails if they drift from styles.css.
 */
export const LINK_PAGE_TOKENS = {
  light: { '--bg': '#f2f6fb', '--text': '#0f1d2f', '--muted': '#525f6f', '--signal-fill': '#ee694f', '--on-signal': '#091628' },
  dark: { '--bg': '#0d1826', '--text': '#f2f5f9', '--muted': '#a8b6c8' },
} as const;

function tokenBlock(tokens: Record<string, string>): string {
  return Object.entries(tokens).map(([name, value]) => `${name}:${value}`).join(';');
}

const LINK_PAGE_SCRIPT = "document.getElementById('f').submit();";
const LINK_PAGE_SCRIPT_HASH = 'sha256-CNpGs301fn1abxhLSmcOuQ1govWG+iiQizQpEPLwBd4=';

/**
 * Adds the provider's verified identity to the signed-in account through the
 * API (`POST /auth/identities/<provider>`), which never moves an identity
 * from another account. Then back to Settings with the result.
 */
async function finishLink(request: Request, env: GatewayEnv, provider: LinkProvider): Promise<Response> {
  if (!isSameOrigin(request, env)) return json({ error: 'forbidden' }, 403);
  const pending = readCookie(request, pendingCookieFor(provider));
  const clearPending = cookie(pendingCookieFor(provider), '', 0, 'None');
  const [expectedState, nonce, mark, accountId] = (pending ?? '').split('.');
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return linkResult('link=failed', [clearPending]);
  }
  const state = form.get('state');
  const idToken = form.get('id_token');
  if (!expectedState || !nonce || mark !== LINK_MARK || typeof state !== 'string' || !sameText(state, expectedState) ||
      typeof idToken !== 'string' || idToken.length === 0) {
    return linkResult('link=failed', [clearPending]);
  }
  const session = webSession(request);
  if (!session) return redirectAfterSignIn(null, 'failed', [clearPending]);
  // Another account signed in on this browser since the link started.
  if (session.accountId !== accountId) return linkResult('link=failed', [clearPending]);

  const apiResponse = await env.API.fetch(new Request(`${API_ORIGIN}/auth/identities/${provider}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${session.jwt}` },
    body: JSON.stringify(provider === 'apple' ? { identityToken: idToken, nonce } : { idToken, nonce }),
  }));
  if (apiResponse.ok) return linkResult(`linked=${provider}`, [clearPending]);
  const error = ((await apiResponse.json().catch(() => null)) as { error?: unknown } | null)?.error;
  if (apiResponse.status === 401 && error !== `${provider}_verification_failed`) {
    // The session itself is no longer accepted: sign in again.
    return redirectAfterSignIn(null, 'failed', [clearPending, cookie(SESSION_COOKIE, '', 0, 'Lax')]);
  }
  const problem = error === 'identity_in_use' ? 'in_use'
    : error === 'provider_already_linked' ? 'already'
      : apiResponse.status === 404 ? 'unavailable' : 'failed';
  return linkResult(`link=${problem}`, [clearPending]);
}

async function devSignIn(request: Request, env: GatewayEnv): Promise<Response> {
  if (!isSameOrigin(request, env)) return json({ error: 'forbidden' }, 403);
  const apiResponse = await env.API.fetch(new Request(`${API_ORIGIN}/auth/dev`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: env.DEV_AUTH_SECRET, client: 'web' }),
  }));
  const body = (await apiResponse.json().catch(() => null)) as { jwt?: unknown } | null;
  if (!apiResponse.ok || !body || typeof body.jwt !== 'string') return json({ error: 'dev_signin_failed' }, 502);
  return new Response(null, {
    status: 204,
    headers: { 'set-cookie': cookie(SESSION_COOKIE, body.jwt, SESSION_MAX_AGE, 'Lax'), 'cache-control': 'no-store' },
  });
}

async function signOut(request: Request, env: GatewayEnv): Promise<Response> {
  if (!isSameOrigin(request, env)) return json({ error: 'forbidden' }, 403);
  const token = readCookie(request, SESSION_COOKIE);
  if (token) {
    try {
      const revoked = await env.API.fetch(new Request(`${API_ORIGIN}/auth/logout`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
      }));
      // A rejected bearer is already unusable. An outage is not a successful
      // revocation; retain the cookie so the member can retry.
      if (revoked.status !== 401) {
        const body = await revoked.json().catch(() => null) as { ok?: unknown } | null;
        if (!revoked.ok || body?.ok !== true) return json({ error: 'signout_failed' }, 502);
      }
    } catch { return json({ error: 'signout_failed' }, 502); }
  }
  return new Response(null, {
    status: 204,
    headers: { 'set-cookie': cookie(SESSION_COOKIE, '', 0, 'Lax'), 'cache-control': 'no-store' },
  });
}

function redirectAfterSignIn(returnPath: string | null, problem: string | null, cookies: string[]): Response {
  const target = new URL(returnPath ?? '/', 'https://web.tres-fort.internal');
  if (problem) target.searchParams.set('signin', problem);
  // Query parameters precede the fragment, so a retry still opens #block.
  const location = target.pathname + target.search + target.hash;
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const value of cookies) headers.append('set-cookie', value);
  return new Response(null, { status: 303, headers });
}

// ---- API forwarding ---------------------------------------------------------

async function forwardToApi(request: Request, env: GatewayEnv, url: URL, upstreamPath?: string): Promise<Response> {
  if (BLOCKED_API_PATHS.has(url.pathname)) return json({ error: 'not_found' }, 404);
  const isRead = READ_METHODS.has(request.method);
  // A connect route is a write the router already matched exactly.
  if (!isRead && !upstreamPath && !isAllowedWrite(request.method, url.pathname)) return json({ error: 'not_allowed' }, 405);
  // Same-origin GET fetches carry no Origin header, so reads rely on the
  // custom header (a cross-site page cannot send it without a CORS preflight,
  // which this gateway never answers) plus Sec-Fetch-Site when the browser
  // sends it. Writes must also carry a matching Origin.
  if (!isSameOrigin(request, env, { requireOrigin: !isRead }) || request.headers.get(WEB_HEADER) !== '1') {
    return json({ error: 'forbidden' }, 403);
  }
  const jwt = readCookie(request, SESSION_COOKIE);
  if (!jwt) return json({ error: 'signed_out' }, 401);
  // A session from before web sign-ins were marked would have its edits
  // recorded as the iPhone app's. Sign in again once instead.
  if (!isWebSession(jwt)) return signedOut();

  let body: ArrayBuffer | undefined;
  if (!isRead && request.method !== 'DELETE') {
    if (!(request.headers.get('content-type') ?? '').startsWith('application/json')) {
      return json({ error: 'unsupported_media_type' }, 415);
    }
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_WRITE_BYTES) return json({ error: 'too_large' }, 413);
  }

  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  if (url.pathname === '/api/buddies' || url.pathname === '/api/buddies/preview') {
    if (!headers.get('x-tresfort-account')) return json({ error: 'account_required' }, 400);
    const zone = request.headers.get('x-device-tz');
    if (zone) headers.set('x-device-tz', zone);
  }
  headers.set('authorization', `Bearer ${jwt}`);
  // Ask for the plan's superset and circuit groups, as the current app does.
  headers.set('x-tresfort-capabilities', 'groups');

  const upstream = await env.API.fetch(new Request(`${API_ORIGIN}${upstreamPath ?? `${url.pathname}${url.search}`}`, {
    method: request.method,
    headers,
    redirect: 'manual',
    ...(body === undefined ? {} : { body }),
  }));
  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.delete('set-cookie');
  responseHeaders.set('cache-control', 'no-store');
  if (upstream.status === 401) {
    // The stored session is no longer accepted: drop it so the page shows sign-in.
    responseHeaders.append('set-cookie', cookie(SESSION_COOKIE, '', 0, 'Lax'));
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}

// ---- Maps -------------------------------------------------------------------

/**
 * The MapKit JS token, for a signed-in page of this site only. Apple accepts
 * the token only from this domain, so it is not a secret; the checks keep
 * other sites and signed-out visitors from spending the site's map quota.
 * The gateway can't verify the session itself, so the API does (`/api/me`).
 */
async function mapsToken(request: Request, env: GatewayEnv): Promise<Response> {
  if (!isSameOrigin(request, env, { requireOrigin: false }) || request.headers.get(WEB_HEADER) !== '1') {
    return json({ error: 'forbidden' }, 403);
  }
  const jwt = readCookie(request, SESSION_COOKIE);
  if (!jwt) return json({ error: 'signed_out' }, 401);
  if (!isWebSession(jwt)) return signedOut();
  const session = await env.API.fetch(new Request(`${API_ORIGIN}/api/me`, {
    headers: { authorization: `Bearer ${jwt}`, accept: 'application/json' },
  }));
  if (session.status === 401) return signedOut();
  if (!session.ok) return json({ error: 'unavailable' }, 502);
  if (!env.MAPKIT_TOKEN) return json({ error: 'not_configured' }, 404);
  return json({ token: env.MAPKIT_TOKEN }, 200);
}

function signedOut(): Response {
  return new Response(JSON.stringify({ error: 'signed_out' }), {
    status: 401,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'set-cookie': cookie(SESSION_COOKIE, '', 0, 'Lax'),
    },
  });
}

/**
 * Whether the stored app JWT was issued to a web sign-in. The gateway only
 * reads the claim; the API still verifies the signature on every call.
 */
export function isWebSession(jwt: string): boolean {
  return jwtClaims(jwt)?.client === 'web';
}

/** The JWT's claims, unverified: the API checks the signature on every call. */
function jwtClaims(jwt: string): { client?: unknown; sub?: unknown } | null {
  const payload = jwt.split('.')[1];
  if (!payload) return null;
  try {
    const claims: unknown = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return claims !== null && typeof claims === 'object' ? claims as { client?: unknown; sub?: unknown } : null;
  } catch {
    return null;
  }
}

// ---- helpers ----------------------------------------------------------------

/**
 * A request counts as same-origin only when the browser says so: Origin, when
 * sent (and always, for state-changing requests), must be this site, and
 * Sec-Fetch-Site, when sent, must be same-origin.
 */
export function isSameOrigin(
  request: Request,
  env: GatewayEnv,
  { requireOrigin = true }: { requireOrigin?: boolean } = {},
): boolean {
  const origin = request.headers.get('origin');
  if (origin === null ? requireOrigin : origin !== env.WEB_ORIGIN) return false;
  const site = request.headers.get('sec-fetch-site');
  return site === null || site === 'same-origin';
}

function cookie(name: string, value: string, maxAge: number, sameSite: 'Lax' | 'None'): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=${maxAge}`;
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      const value = part.slice(index + 1).trim();
      return value.length ? value : null;
    }
  }
  return null;
}

function base64UrlEncode(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(text: string): string | null {
  try {
    return atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  } catch {
    return null;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
