-- Migration 0079: sign-in identities beside Sign in with Apple
-- (docs/plans/android-app, P1; design in docs/plans/android-app/spec.md).
--
-- Apple stays where it is: users.apple_sub, untouched, so every shipped app
-- build keeps signing in exactly as before. This table holds the other
-- providers a member signs in with. Today that is Google, for the Android
-- app and the web. One account holds at most one identity per provider, and
-- an identity belongs to exactly one account; accounts are never matched or
-- merged by email (`email` is kept for display only).
--
-- An account created by a Google sign-in has no Apple subject. Its
-- users.apple_sub holds the reserved placeholder 'tres-fort:account:<id>',
-- in the same family as the existing reserved values, until the member links
-- Sign in with Apple. Account deletion removes these rows with the account,
-- and the account export includes them.
--
-- users.google_first marks, for good, an account a Google sign-in created.
-- Linking Apple later replaces the placeholder, so the placeholder alone
-- cannot keep such an account out of the owner fallback (earliest account
-- when OWNER_APPLE_SUB is unset) or the owner bootstrap checks; this flag
-- does. A Google-first account is never the owner.
ALTER TABLE users ADD COLUMN google_first INTEGER NOT NULL DEFAULT 0
  CHECK (google_first IN (0, 1));

CREATE TABLE IF NOT EXISTS user_identities (
  provider TEXT NOT NULL CHECK (provider IN ('google')),
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject),
  UNIQUE (user_id, provider)
);
