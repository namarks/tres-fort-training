-- Migration 0080: one-time sign-in handoff codes
-- (docs/plans/android-app P1; design in docs/plans/android-app/spec.md).
--
-- Android has no Sign in with Apple SDK, so the app opens the web gateway's
-- existing Apple redirect in a Custom Tab. When Apple's form_post comes back
-- for an Android attempt, the API verifies the identity token as usual but
-- issues no session yet: it keeps a single-use code here, valid for 60
-- seconds and bound to the PKCE challenge the app chose. The gateway sends
-- the code to the app through an App Link, and the app exchanges it with
-- the matching verifier at POST /auth/handoff for its app JWT.
--
-- Only the SHA-256 of the code is stored, never a session token. Expired and
-- used rows are deleted; account deletion removes a member's rows.
CREATE TABLE IF NOT EXISTS auth_handoffs (
  code_sha256 TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_challenge TEXT NOT NULL,
  client TEXT NOT NULL CHECK (client IN ('android')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_handoffs_expires ON auth_handoffs (expires_at);
