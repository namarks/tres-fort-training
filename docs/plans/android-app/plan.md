# Tres Fort on Android

Slug: android-app · Status: gated · Updated: 2026-11-29 · Theme: platform

## Goal

A member with an Android phone installs Tres Fort from Google Play, signs in
without an Apple ID, and trains from the same plan as an iPhone member: sees
Today and the calendar, runs a lifting workout set by set (offline included),
brings workouts in from Health Connect, records a run with GPS, a heart-rate
strap and the planned steps, and makes everyday plan changes on the phone.
Every feature works without AI. The app reads and writes through the same REST
endpoints, versioned writers, idempotent logs and audit trail as the iOS app
and the web, and the Worker stays the single source of truth.

Asked for by the owner on 2026-11-29 ("Create the Android version of the
app"). Before then no plan covered Android or sign-in without Apple; the
2026-11-16 review in [Plan on the web](../web-app/plan.md) sized the options
and the owner left it for later.

## Approach (pending the owner's pick, P0)

Three ways to build it were put to the owner. The phases below assume the
recommended one; P0 records the choice and the phases change if another is
picked.

1. **React Native with Expo, in TypeScript (recommended).** The Worker and
   the web app already share pure TypeScript rule modules: the calendar
   projection, program weeks and per-week targets, block layers, run steps,
   sports, training load, workout summaries and exercise groups
   (`src/calendarProjection.ts`, `src/programTargets.ts`,
   `src/programLayers.ts`, `src/runSteps.ts`, `src/sports.ts`, ...; the web
   imports them from `../../src`). An Expo app imports the same files, so
   Android adds no third copy of the rules that iOS must already keep in
   byte-for-byte parity, and the existing Vitest suites stay the contract.
   Parts that must keep running with the screen off (the run recorder's
   location service, the heart-rate strap, the rest timer notification) are
   written as Kotlin Expo modules, so recording never depends on JavaScript
   staying awake. Health Connect, Bluetooth and speech have maintained
   libraries; anything they miss is a small Kotlin module.
2. **Native Kotlin with Jetpack Compose.** Android's own toolkit and the best
   fit for Health Connect, background recording and a later Wear OS app,
   but it needs a third port of the rule modules above, checked against the
   shared JSON fixtures in `ios/TresFortTests/Fixtures/`, and every later
   rule change lands in Swift, TypeScript and Kotlin.
3. **A phone-sized web app first.** Logging lifting, entering activities,
   uploading `.fit` files and connecting sources from a phone browser, with
   no store review. A browser cannot read Health Connect, record a run in the
   background or use a heart-rate strap reliably, so a native app still
   follows. This reverses the web plan's "the web is not for training"
   scope (owner, 2026-11-01).

Either native option builds on Linux, so cloud sessions and GitHub's hosted
Linux runners can build and unit test it; no Mac or self-hosted runner is
involved.

## Phases

- [ ] **P0 — Approach and first-release scope**
  - The owner picks the approach above and confirms the first release:
    sign-in, Today and the calendar, lifting, Health Connect import and
    hand-entered activities (P1 to P4), then the run recorder and phone plan
    editing (P5, P6), then the rest (P7).
  - The owner sets up a Google Play developer account and decides whether
    it is a personal or an organization account (see notes); Google Cloud
    sign-in client IDs are created during P1.
- [ ] **P1 — Sign in without Apple (Worker and web)**
  - One account can hold several sign-in identities: a migration adds an
    identity table (provider, subject, user) backfilled from
    `users.apple_sub`, and sign-in, account deletion and owner claim look
    accounts up through it. `apple_sub` is `NOT NULL` today; the spec
    chooses between rebuilding `users` and keeping Apple's column for Apple
    identities only, before any SQL is written.
  - `POST /auth/google` verifies a Google ID token against Google's keys and
    the configured client IDs, with the same nonce, invite code and
    session-family rules as `/auth/apple`, and issues the same app JWT with
    a `client: 'android'` claim, audited as `actor='android'`.
  - Sign in with Apple on Android uses the existing web Services ID through
    a browser redirect, so an iPhone member moving to Android keeps their
    account. A signed-in member can link another sign-in from Settings
    (app and web); linking never happens by matching email, because Hide My
    Email addresses do not match.
  - The web gains "Sign in with Google" through the same gateway, so a
    member without any Apple device can plan on the web too.
  - `/.well-known/assetlinks.json` beside the AASA file, so `/join/:code`
    invites open the Android app.
  - Everything is additive: App Store builds 55 and 70 and current
    TestFlight builds keep signing in with Apple unchanged.
- [ ] **P2 — Android app shell, sync and CI**
  - Design options first, through the HTML mock kit in
    `docs/DESIGN-SYSTEM.md` (navy and orange, orange only for the next
    action and where you are); the owner picks one before screens are
    built. Colors come from the same tokens as `BrandPalette`/`Theme`.
  - The app lives in `android/` (Expo project; the generated native project
    is not committed). It signs in (P1), pulls `GET /api/state?since=&sets_since=`
    into an account-scoped local store, and shows Today and the calendar
    read-only, computed by the shared TypeScript rules.
  - A new CI check, `Android build + tests`, runs on a hosted Linux runner:
    typecheck, unit tests (including the shared rule fixtures) and a debug
    build. An emulator smoke journey joins the nightly release check.
- [ ] **P3 — Lifting on Android**
  - Start or resume a workout, the set-by-set runner with rest timer (a
    notification while the screen is off), timed and cardio sets, warm-ups,
    supersets and circuits, swaps and corrections, finish with feedback.
  - Offline as on iOS: client UUIDs as idempotency keys, a durable outbox,
    account and epoch ownership, runner checkpoints with the same recovery
    rules as `RunnerRecovery` (a complete, previously live-certified plan
    before an offline start), and ordered workouts per date by
    `(date, slot)`.
- [ ] **P4 — Health Connect and activities**
  - Read workouts from Health Connect (exercise sessions with heart rate,
    power, cadence, distance, elevation and, with the member's consent, the
    route; swim laps and strokes where present) and weight, the Android
    counterpart of Apple Health. The Worker stores them through the existing
    Apple Health write path generalized to a `health_connect` source, ranked
    like Apple Health in cross-source dedup and covered by the same
    `share_health_activities` opt-in.
  - The Activity tab: history, detail with charts and maps, hand-entered
    runs, rides, swims, walks and other sports, `.fit` import and the effort
    rating, all through existing endpoints.
- [ ] **P5 — Plan changes on the phone**
  - Change, skip or move a date, add to a day, one-time workouts, workout
    and slot editing, the weekly schedule and the run step editor, matching
    the iPhone's Plan tab. Deep plan design stays on the web.
- [ ] **P6 — Run recorder**
  - A foreground location service records GPS with auto-pause, a Bluetooth
    heart-rate strap (standard heart-rate service), planned steps with
    spoken cues and 3-2-1 beeps, laps per step, splits, heart-rate
    recovery and barometer climb where the phone has one. The run uploads
    as TCX to `POST /api/activities/recordings`, like the iPhone recorder,
    and is offered to Health Connect.
- [ ] **P7 — The rest of the app**
  - Groups (feed, invites through App Links), connections (intervals.icu and
    WHOOP; Garmin no earlier than 2026-12-08 and behind the same switch as
    iOS), approving an AI coach connection from the phone, reminders,
    a home screen widget, problem reports and account deletion.
- [ ] **P8 — Google Play release**
  - Internal testing, then a closed test, then production, each upload on
    the owner's own written go-ahead. Store listing, Data safety answers,
    the Health Connect permissions declaration, foreground service
    declarations and the privacy page updated for Android.

## Execution frontier

- P0

## Dependencies

Within this plan, P1 and P2 follow P0 and can run side by side; P3 to P6
need P2's sign-in, sync and local store.

| Local phase | Relationship | Target | Reason |
|---|---|---|---|
| P0 | gated_by | external:owner-android-approach | The owner picks how the app is built and what the first release holds. |
| P1 | coordinates_with | plan:web-app | The web gateway gains Google sign-in and a linked-sign-ins setting. |
| P4 | coordinates_with | plan:sport-activities | Health Connect sports map onto the same sport names and loads. |
| P6 | coordinates_with | plan:run-recorder | Same upload, laps and recovery format as the iPhone recorder. |
| P6 | coordinates_with | plan:planned-runs | Follows the shared `run_steps` format and cues. |
| P7 | coordinates_with | plan:garmin | Garmin stays hidden until no earlier than 2026-12-08 and never reaches the coach. |
| P7 | coordinates_with | plan:bring-your-own-ai-coach | Mobile approval of a coach connection. |
| P8 | gated_by | external:google-play-developer-account | Needs the owner's Play Console account and each upload's go-ahead. |

## Next step

**Now (@owner):** Pick the approach (P0) and confirm the first-release scope.
Then P1 (sign-in) and P2 (shell, sync, CI, design options) can start in
parallel.

## Notes / open questions

- Size, roughly: P1 two to three PRs, P2 three to four, P3 four to six, P4
  three to five, P5 three to five, P6 four to six, P7 three to five, P8 one
  or two plus store review. A first internal build that signs in, shows
  Today and logs a lifting workout is P1 to P3, about ten to thirteen PRs.
- Google Play: personal developer accounts created after November 2023 must
  run a closed test with at least 12 opted-in testers for 14 days in a row
  before production; organization accounts skip that but need a D-U-N-S
  number. The account costs a one-time $25 and needs identity verification.
- Health Connect is part of Android 14 and later and an app from Play on
  Android 9 to 13. Apps read 30 days back by default; older history and
  background reads need extra permissions and Play's health declaration.
  Routes need the member's consent per session or "always".
- Devices: GPS, Bluetooth and Health Connect need a real Android phone for
  acceptance; the owner has an iPhone, so a test phone or an Android-using
  tester is needed by P4. The Mac mini can run an emulator for screens.
- Not in this plan: Wear OS, an Android tablet Station, partner training on
  a tablet. Each can follow as its own plan.
- No AI anywhere on the device; the coach stays an optional outside app,
  as on iOS. Garmin data never goes to the coach on any platform.
