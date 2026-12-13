/**
 * Apple Push Notification service client (accountability-buddies P0).
 *
 * Token-based authentication: an ES256 JWT signed with the APNs key
 * (`APNS_KEY_ID`, `APNS_PRIVATE_KEY`, both Worker secrets) and the team id
 * (`APPLE_TEAM_ID`). Dormant when any of them is missing. The fetcher is
 * injectable so tests make no network calls.
 */
import { importPKCS8, SignJWT } from 'jose';
import type { Env } from './types';

export type ApnsEnvironment = 'production' | 'sandbox';

export interface ApnsConfig {
  keyId: string;
  teamId: string;
  privateKey: string;
  topic: string;
}

export interface ApnsAlert {
  title: string;
  body: string;
}

export interface ApnsMessage {
  alert: ApnsAlert;
  /** iOS notification category, for actions the app registers. */
  category?: string;
  /** Groups a member's notifications in Notification Center. */
  threadId?: string;
  /** Small app-defined fields the app reads on tap (no training data). */
  data?: Record<string, string>;
  /** Replaces an earlier notification with the same id on the device. */
  collapseId?: string;
}

/** What one send did to one device token. */
export type ApnsResult =
  | { ok: true }
  | { ok: false; reason: 'token_invalid' | 'rejected' | 'unavailable' | 'unknown'; status?: number; apnsReason?: string };

export type ApnsFetcher = (url: string, init: RequestInit) => Promise<Response>;

const HOSTS: Record<ApnsEnvironment, string> = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com',
};

// Apple accepts a provider token for up to an hour and refuses refreshes
// more often than every 20 minutes; reuse one for 40.
const TOKEN_REUSE_SECONDS = 40 * 60;
// Device tokens are hex today; accept up to 200 characters for future lengths.
const DEVICE_TOKEN = /^[0-9a-f]{64,200}$/;
// Reasons that mean the token will never work again: forget it.
const DEAD_TOKEN_REASONS = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic']);

export function isDeviceToken(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_TOKEN.test(value);
}

export function apnsConfig(env: Env): ApnsConfig | null {
  const keyId = env.APNS_KEY_ID?.trim();
  const teamId = env.APPLE_TEAM_ID?.trim();
  const privateKey = env.APNS_PRIVATE_KEY?.trim();
  const topic = env.APPLE_BUNDLE_ID?.trim();
  if (!keyId || !teamId || !privateKey || !topic) return null;
  return { keyId, teamId, privateKey, topic };
}

let cachedToken: { key: string; jwt: string; issuedAt: number } | null = null;

/** The provider token, reused across sends for up to 40 minutes. */
export async function apnsProviderToken(config: ApnsConfig, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const cacheKey = `${config.teamId}:${config.keyId}`;
  if (cachedToken && cachedToken.key === cacheKey && nowSeconds - cachedToken.issuedAt < TOKEN_REUSE_SECONDS) {
    return cachedToken.jwt;
  }
  const key = await importPKCS8(config.privateKey, 'ES256');
  const jwt = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: config.keyId })
    .setIssuer(config.teamId)
    .setIssuedAt(nowSeconds)
    .sign(key);
  cachedToken = { key: cacheKey, jwt, issuedAt: nowSeconds };
  return jwt;
}

/** For tests: forget the cached provider token. */
export function resetApnsProviderTokenForTests(): void {
  cachedToken = null;
}

export function apnsPayload(message: ApnsMessage): string {
  const aps: Record<string, unknown> = {
    alert: { title: message.alert.title, body: message.alert.body },
    sound: 'default',
  };
  if (message.category) aps.category = message.category;
  if (message.threadId) aps['thread-id'] = message.threadId;
  return JSON.stringify({ aps, ...(message.data ?? {}) });
}

export async function sendApns(
  config: ApnsConfig,
  environment: ApnsEnvironment,
  deviceToken: string,
  message: ApnsMessage,
  fetcher: ApnsFetcher = (url, init) => fetch(url, init),
): Promise<ApnsResult> {
  const headers: Record<string, string> = {
    authorization: `bearer ${await apnsProviderToken(config)}`,
    'apns-topic': config.topic,
    'apns-push-type': 'alert',
    'apns-priority': '10',
    'content-type': 'application/json',
  };
  if (message.collapseId) headers['apns-collapse-id'] = message.collapseId;
  let response: Response;
  try {
    response = await fetcher(`${HOSTS[environment]}/3/device/${deviceToken}`, {
      method: 'POST',
      headers,
      body: apnsPayload(message),
    });
  } catch {
    // The request may have reached Apple before the connection failed, so
    // whether it was delivered is unknown; callers must not resend it.
    return { ok: false, reason: 'unknown' };
  }
  if (response.status === 200) return { ok: true };
  const apnsReason = await response
    .json<{ reason?: unknown }>()
    .then((b) => (typeof b.reason === 'string' ? b.reason : undefined))
    .catch(() => undefined);
  if (response.status === 410 || (apnsReason && DEAD_TOKEN_REASONS.has(apnsReason))) {
    return { ok: false, reason: 'token_invalid', status: response.status, apnsReason };
  }
  if (response.status === 429 || response.status >= 500) {
    return { ok: false, reason: 'unavailable', status: response.status, apnsReason };
  }
  return { ok: false, reason: 'rejected', status: response.status, apnsReason };
}
