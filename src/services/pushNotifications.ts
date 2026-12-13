/**
 * Push notification tokens and sending (accountability-buddies P0).
 *
 * Owns `push_tokens` and `notification_log` (migration 0082). Callers name
 * each notification with a dedupe key, so a cron retry or a rule that fires
 * twice never notifies twice. Quiet hours follow the recipient's device time
 * zone (`users.timezone`). Message text is never stored.
 */
import {
  type ApnsConfig,
  type ApnsEnvironment,
  type ApnsFetcher,
  type ApnsMessage,
  apnsProviderToken,
  sendApns,
} from '../apns';

/** Most device tokens kept per account; the oldest beyond this are dropped. */
export const MAX_PUSH_TOKENS_PER_USER = 10;
/** No push to a member's devices from 9 PM until 7 AM their time. */
export const QUIET_HOURS = { start: 21, end: 7 } as const;

export type PushSendStatus = 'sent' | 'duplicate' | 'quiet' | 'disabled' | 'no_device' | 'failed' | 'uncertain';

export interface PushSendRequest {
  recipientId: string;
  /** A short label for the log, such as `buddy_missed` or `test`. */
  kind: string;
  /** Unique per notification; a repeat send with the same key does nothing. */
  dedupeKey: string;
  message: ApnsMessage;
  /** Defaults to true. Only a send the member asked for themselves skips it. */
  respectQuietHours?: boolean;
}

export interface PushDeps {
  config: ApnsConfig | null;
  fetcher?: ApnsFetcher;
  now?: number;
}

export interface PushSendResult {
  status: PushSendStatus;
  devices: number;
}

export async function registerPushToken(
  db: D1Database,
  userId: string,
  appSessionId: string | null,
  token: string,
  environment: ApnsEnvironment,
  now = Date.now(),
): Promise<{ ok: true }> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO push_tokens (token, user_id, app_session_id, platform, environment, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'ios', ?4, ?5, ?5)
         ON CONFLICT(token) DO UPDATE SET
           user_id = excluded.user_id,
           app_session_id = excluded.app_session_id,
           environment = excluded.environment,
           created_at = CASE WHEN push_tokens.user_id = excluded.user_id THEN push_tokens.created_at ELSE excluded.created_at END,
           updated_at = excluded.updated_at`,
      )
      .bind(token, userId, appSessionId, environment, now),
    db
      .prepare(
        `DELETE FROM push_tokens WHERE user_id = ?1 AND token NOT IN (
           SELECT token FROM push_tokens WHERE user_id = ?1 ORDER BY updated_at DESC, token LIMIT ?2)`,
      )
      .bind(userId, MAX_PUSH_TOKENS_PER_USER),
  ]);
  return { ok: true };
}

export async function unregisterPushToken(db: D1Database, userId: string, token: string): Promise<{ removed: boolean }> {
  const r = await db.prepare('DELETE FROM push_tokens WHERE token = ?1 AND user_id = ?2').bind(token, userId).run();
  return { removed: (r.meta.changes ?? 0) > 0 };
}

/** Sign-out: the session's devices stop receiving this account's pushes. */
export async function removeSessionPushTokens(db: D1Database, userId: string, appSessionId: string): Promise<void> {
  await db
    .prepare('DELETE FROM push_tokens WHERE user_id = ?1 AND app_session_id = ?2')
    .bind(userId, appSessionId)
    .run();
}

export async function countPushTokens(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM push_tokens WHERE user_id = ?1')
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** The hour (0-23) in an IANA time zone; null for an unknown zone. */
export function localHour(timeZone: string | null, nowMs: number): number | null {
  if (!timeZone) return null;
  try {
    const hour = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' })
      .formatToParts(new Date(nowMs))
      .find((p) => p.type === 'hour')?.value;
    const n = Number(hour);
    return Number.isInteger(n) && n >= 0 && n <= 23 ? n : null;
  } catch {
    return null;
  }
}

/**
 * Whether now is inside the recipient's quiet hours. A member whose time
 * zone is unknown is treated as US Pacific, where most members are.
 */
export function inQuietHours(timeZone: string | null, nowMs: number): boolean {
  const hour = localHour(timeZone, nowMs) ?? localHour('America/Los_Angeles', nowMs) ?? 12;
  return hour >= QUIET_HOURS.start || hour < QUIET_HOURS.end;
}

export async function sendPushNotification(db: D1Database, deps: PushDeps, req: PushSendRequest): Promise<PushSendResult> {
  if (!deps.config) return { status: 'disabled', devices: 0 };
  const now = deps.now ?? Date.now();
  if (req.respectQuietHours !== false) {
    const user = await db
      .prepare('SELECT timezone FROM users WHERE id = ?1')
      .bind(req.recipientId)
      .first<{ timezone: string | null }>();
    if (inQuietHours(user?.timezone ?? null, now)) return { status: 'quiet', devices: 0 };
  }
  // Sign the provider token before claiming, so a bad key fails without
  // holding the dedupe key.
  await apnsProviderToken(deps.config);
  // Claim the dedupe key. A failed (retriable) earlier attempt may be
  // claimed again; anything else already in the log is a duplicate.
  const claim = await db
    .prepare(
      `INSERT INTO notification_log (dedupe_key, recipient_id, kind, status, devices, created_at, updated_at)
       VALUES (?1, ?2, ?3, 'sending', 0, ?4, ?4)
       ON CONFLICT(dedupe_key) DO UPDATE SET status = 'sending', updated_at = excluded.updated_at
       WHERE notification_log.status = 'failed'`,
    )
    .bind(req.dedupeKey, req.recipientId, req.kind, now)
    .run();
  if ((claim.meta.changes ?? 0) === 0) return { status: 'duplicate', devices: 0 };

  // Until a request reaches APNs nothing can have been delivered, so a
  // failure here hands the key back as retriable.
  let tokens: D1Result<{ token: string; environment: ApnsEnvironment }>;
  try {
    tokens = await db
      .prepare('SELECT token, environment FROM push_tokens WHERE user_id = ?1 ORDER BY updated_at DESC')
      .bind(req.recipientId)
      .all<{ token: string; environment: ApnsEnvironment }>();
  } catch (error) {
    await db
      .prepare("UPDATE notification_log SET status = 'failed', updated_at = ?2 WHERE dedupe_key = ?1")
      .bind(req.dedupeKey, now)
      .run()
      .catch(() => undefined);
    throw error;
  }
  let delivered = 0;
  let retriable = false;
  let maybeDelivered = false;
  const dead: string[] = [];
  for (const row of tokens.results) {
    const result = await sendApns(deps.config, row.environment, row.token, req.message, deps.fetcher);
    if (result.ok) delivered += 1;
    else if (result.reason === 'token_invalid') dead.push(row.token);
    else if (result.reason === 'unavailable') retriable = true;
    else if (result.reason === 'unknown') maybeDelivered = true;
  }
  // 'failed' is the only reclaimable status, so a send that may have
  // reached a device is never marked failed.
  const status: PushSendStatus =
    delivered > 0 ? 'sent' : maybeDelivered ? 'uncertain' : retriable ? 'failed' : 'no_device';
  const writes = [
    db
      .prepare('UPDATE notification_log SET status = ?2, devices = ?3, updated_at = ?4 WHERE dedupe_key = ?1')
      .bind(req.dedupeKey, status, delivered, now),
    ...dead.map((token) =>
      db.prepare('DELETE FROM push_tokens WHERE token = ?1 AND user_id = ?2').bind(token, req.recipientId),
    ),
  ];
  await db.batch(writes);
  return { status, devices: delivered };
}
