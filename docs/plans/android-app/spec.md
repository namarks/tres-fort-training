# Android app: implementation notes

Supporting material for [plan.md](plan.md). Phase status lives only in the
plan.

## P1 — Sign in without Apple

### What exists

- `users.apple_sub TEXT UNIQUE NOT NULL` (migration 0001) is the only sign-in
  key. About 60 references in `src/db.ts`, `src/auth.ts`, `src/oauth.ts`,
  `src/services/oauthGrants.ts` and `src/services/memberUsage.ts` read it.
- The column already holds non-Apple principals under reserved values that
  Apple subjects never use: `mcp-owner` (`BOOTSTRAP_APPLE_SUB`, the seeded
  owner before a claim), `tres-fort:test-member:` (`TEST_MEMBER_APPLE_SUB_PREFIX`,
  the owner's throwaway member) and `tres-fort:app-review`
  (`APP_REVIEW_SUB`, retired). Each is recognised by its exact value or
  prefix; none needed a schema change.
- `requireAppJwt` checks the live `users` row on every call, and the app JWT
  carries `client: 'web'` for web sign-ins (`AppClient = 'ios' | 'web'`),
  which becomes the audit `actor`.
- Account deletion deletes an explicit list of tables in one batch
  (`src/db.ts`, before `DELETE FROM users`).

### Design

Keep Apple exactly where it is, and add other providers beside it.

1. **Apple stays in `users.apple_sub`.** Every existing Apple path (native
   and web sign-in, owner pinning by `OWNER_APPLE_SUB`, owner claim and
   bootstrap, the deleted-owner tombstone, group safety operator) is
   untouched, so App Store builds 55 and 70 and every TestFlight build keep
   working with no change in behaviour.
2. **Migration 0079 `user_identities`:**
   `provider TEXT NOT NULL CHECK (provider IN ('google'))`,
   `subject TEXT NOT NULL`, `user_id TEXT NOT NULL REFERENCES users(id)`,
   `email TEXT` (display only, never used to match),
   `created_at INTEGER NOT NULL`, `PRIMARY KEY (provider, subject)`,
   `UNIQUE (user_id, provider)` (one Google sign-in per account). No
   backfill: Apple identities are not copied, so there is one source of truth
   for each provider. Account deletion deletes the member's rows in the same
   batch.
3. **A Google-first account** gets `users.apple_sub =
   'tres-fort:account:' || users.id`, a new reserved prefix in the same
   family as the existing ones, so the `NOT NULL UNIQUE` column needs no
   rebuild. A helper `isAppleSubject(value)` (false for every reserved value)
   tells a real Apple subject apart. Apple token revocation at deletion
   already reports `manual_required` when no Apple token is stored. Such an
   account can never become the owner: owner claim, bootstrap and
   `OWNER_APPLE_SUB` matching stay Apple-only. Because linking Apple later
   removes the placeholder, the same migration adds
   `users.google_first INTEGER NOT NULL DEFAULT 0`, set to 1 for good when
   a Google sign-in creates the account. The no-`OWNER_APPLE_SUB` fallback
   (earliest account), the bootstrap check and the bootstrap insert's
   empty-table guard skip `google_first` rows, and linking refuses the
   configured `OWNER_APPLE_SUB`.
4. **`POST /auth/google`** `{ idToken, nonce, invite_code? }` →
   `{ jwt, user, group_id? }`:
   - Verify the ID token against Google's published keys (cached like the
     Apple JWKS), `iss` `accounts.google.com` or
     `https://accounts.google.com`, `aud` in the non-secret
     `GOOGLE_CLIENT_IDS` (the server client ID the Android app passes to
     Credential Manager, and the web client ID), `exp`, and `nonce` equal to
     the body's nonce. Missing configuration makes the route answer 404, as
     `/auth/dev` does without its secret.
   - Known `(google, sub)` → that account. Unknown → a new account with no
     memberships (the same open sign-in as Apple's path 4), then the same
     best-effort invite redemption.
   - The same deletion-in-progress refusal, session family (`sid`) and
     revocation as Apple sign-in. The JWT carries `client: 'android'` from
     the Android app (a `client` field in the body, allowed values `android`
     or `web`), so `AppClient` becomes `'ios' | 'web' | 'android'` and
     audits record `actor='android'`. No Google token is stored, so deletion
     has nothing to revoke at Google.
5. **Linking while signed in.** `POST /auth/identities/google`
   `{ idToken, nonce }` adds Google to the current account;
   `POST /auth/identities/apple` `{ identityToken, nonce? }` replaces a
   `tres-fort:account:` placeholder with the verified Apple subject (a token
   issued to the web Services ID must carry its nonce). Both refuse with
   `identity_in_use` (409) when the identity belongs to another account and
   `provider_already_linked` (409) when the account already has one; there
   is no account merge. `GET /auth/identities` lists the account's
   sign-ins; `DELETE /auth/identities/google` removes Google only while
   Apple remains (`last_sign_in`, 409, otherwise). Every change writes an
   `audit_log` row. Matching by email never happens: Hide My Email
   addresses differ from a member's Google address. The routes sit beside
   `/auth/google` so the provider verifiers are shared and injectable in
   tests; the web gateway forwards them when the web's Settings gains
   "Sign-in methods".
6. **Sign in with Apple on Android.** There is no Apple SDK on Android. The
   app opens a Custom Tab on the web gateway's existing Apple redirect
   (Services ID `com.nmarkspdx.tresfort.web`) with a `platform=android`
   start parameter and a PKCE `code_challenge`. After Apple's `form_post`
   the gateway does not set its cookie; it mints a single-use, 60-second
   handoff code bound to the challenge and redirects to the App Link
   `https://app.tresfort.app/android/signed-in?code=…`. The app exchanges
   the code and its verifier at `POST /auth/handoff` for the JWT. The Apple
   return URL is unchanged, so the owner registers nothing new at Apple.
7. **Google on the web.** The gateway gains `/auth/google/start` and a
   `form_post` callback (`response_type=id_token`, fresh state and nonce in
   the same 10-minute `__Host-` cookie as Apple), then calls
   `/auth/google` with `client: 'web'`. Settings shows "Sign-in methods"
   with Link Google or Link Apple.
8. **App Links.** `/.well-known/assetlinks.json` on `app.tresfort.app` (and
   the invite host) lists the Android package and its signing certificate
   fingerprints, so `/join/:code` invites and the sign-in handoff open the
   app.

### Owner setup (when the PR needs it)

- A Google Cloud project with an OAuth consent screen (name, privacy URL),
  a web client ID (used by the Android app as its server client ID and by
  the web) and an Android client ID registered with the app's package name
  and signing certificate SHA-1. Client IDs are public configuration in
  `wrangler.jsonc`; no secret is needed for ID-token sign-in.
- The Android package name. Proposed: `com.nmarkspdx.tresfort`, the same as
  the iOS bundle ID.

### Tests

- Vitest (real D1): new Google account, returning Google account, invite
  redemption, deletion refusal, `actor='android'` on a plan write, linking
  both ways and `identity_in_use`, unlinking the last sign-in refused,
  account deletion removes identities, a Google account never claims the
  owner, and every existing Apple sign-in test unchanged.
- A stubbed Google key set in the vitest config, like Apple's.
