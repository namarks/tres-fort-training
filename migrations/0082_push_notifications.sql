-- Server push (accountability-buddies P0, shared with
-- group-experience-and-governance P2). The app registers its APNs device
-- token per account and app session; the Worker sends through APNs.
--
-- push_tokens: one row per device token. A token belongs to one account at
-- a time: registering it under another account moves it. Rows are removed
-- at sign-out (in the session revocation's batch; a revoked session can't
-- register), account deletion and when APNs rejects the token.
--
-- notification_log: one row per notification the Worker decided to send,
-- keyed by a caller-chosen dedupe key, so a cron retry or a repeated rule
-- never notifies twice. Only 'failed' (APNs answered that it could not take
-- the request) may be claimed again; 'uncertain' (the connection broke, so
-- the push may have arrived) may not. Holds no message text.
CREATE TABLE push_tokens (
  token TEXT PRIMARY KEY CHECK (length(token) BETWEEN 64 AND 200),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app_session_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('ios')),
  environment TEXT NOT NULL CHECK (environment IN ('production', 'sandbox')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX ix_push_tokens_user ON push_tokens(user_id);

CREATE TABLE notification_log (
  dedupe_key TEXT PRIMARY KEY,
  recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'uncertain', 'no_device', 'failed')),
  devices INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX ix_notification_log_recipient ON notification_log(recipient_id, created_at);
