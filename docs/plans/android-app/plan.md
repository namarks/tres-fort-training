# Tres Fort on Android

Slug: android-app · Status: gated · Updated: 2026-12-12 · Theme: platform

## Goal

A member with an Android phone installs Tres Fort from Google Play, signs in
with Google, and trains from the same plan as an iPhone member: sees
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

## Approach (owner, 2026-11-29): native Kotlin with Jetpack Compose

The owner picked a native app in Kotlin with Jetpack Compose, Android's own
toolkit: the best fit for Health Connect, a foreground run recorder, a
Bluetooth heart-rate strap and a later Wear OS app. Also considered: React
Native with Expo, which would have imported the Worker's TypeScript rule
modules directly as the web does, and a phone-sized web app first, which
cannot read Health Connect or record a run in the background.

The cost of native is a third copy of the pure rules that iOS already keeps
in parity with the Worker: the calendar projection, program weeks and
per-week targets, block layers, run steps, sports, training load, workout
summaries and exercise groups (`src/calendarProjection.ts`,
`src/programTargets.ts`, `src/programLayers.ts`, `src/runSteps.ts`,
`src/sports.ts`, ...). To keep three copies honest:

- The Kotlin ports live in a pure JVM Gradle module (`core`, no Android
  dependency), so they run as plain unit tests on Linux.
- They are tested against the same JSON contract fixtures as Swift
  (`ios/TresFortTests/Fixtures/*.json`, read in place, not copied). Where a
  rule is only pinned by a Vitest suite today, the PR that ports it first
  adds a JSON fixture that the TypeScript, Swift and Kotlin tests all read.
- A rule change is not done until all three copies pass the shared
  fixtures; `AGENTS.md` names Kotlin beside Swift once the first port lands.

The app builds on Linux, so cloud sessions and GitHub's hosted Linux runners
build and test it; no Mac or self-hosted runner is involved.

## Phases

- [x] **P0 — Approach and first-release scope**
  - Decided by the owner on 2026-11-29: native Kotlin with Jetpack Compose.
  - First release as proposed, open to the owner: sign-in, Today and the
    calendar, lifting, Health Connect import and hand-entered activities
    (P1 to P4), then plan changes on the phone and the run recorder (P5,
    P6), then the rest (P7).
- [ ] **P1 — Sign in without Apple (Worker and web)**
  - Built 2026-11-29 (Worker): migration 0079 `user_identities`,
    `POST /auth/google`, `/auth/identities` (list, link Google or Apple,
    unlink Google), the `android` client claim and audit actor, export and
    deletion of identities, and Google accounts kept out of the owner
    paths (`test/auth_google.test.ts`, PR #45 merged).
  - Merged PR #46 adds "Continue with Google" to the web sign-in page and serves
    Android App Links for group invites on the API host. Android and web sign-in use the public web client in the
    `tres-fort-training` Google Cloud project. Android installs also need
    an OAuth client for their package and signing certificate. Invite verification
    uses the Play signing certificate’s SHA-256. Before deploying the merged
    Android work, verify migrations 0079 (Google identities) and 0080 (Android
    usage) are applied. The owner authorizes
    the production migration and the API, web and public-site deployments.
  - Built 2026-11-30 (linking from the web): Settings → "Sign-in methods"
    on the web adds Apple or Google to the signed-in account and removes
    Google, and `POST /auth/google` makes a new account only with
    `create: true` after the member chose one (otherwise 404 `no_account`),
    so an existing member never ends up with an empty Google account
    (spec.md items 4, 6, 7 and 9).
  - One account can hold several sign-in identities. Apple stays in
    `users.apple_sub`, untouched; a migration adds `user_identities` for
    Google, and a Google-first account holds a reserved
    `tres-fort:account:` placeholder in `apple_sub`, like the existing
    test-member and bootstrap values. Design in [spec.md](spec.md#p1--sign-in-without-apple).
  - `POST /auth/google` verifies a Google ID token against Google's keys and
    the configured client IDs, with the same nonce, invite code and
    session-family rules as `/auth/apple`, and issues the same app JWT with
    a `client: 'android'` claim, audited as `actor='android'`.
  - Owner decision, 2026-11-30: Google is the Android app's only sign-in
    method. An existing Apple member moving to Android first links Google
    while signed in to the same account on the web, then uses that Google
    account on Android. PR #48 includes the web linking work from PR #47.
    Links are established by a verified identity and explicit member consent.
  - The web gains "Sign in with Google" through the same gateway, so a
    member without any Apple device can plan on the web too.
  - `/.well-known/assetlinks.json` beside the AASA file, so `/join/:code`
    invites open the Android app.
  - Everything is additive: App Store builds 55 and 70 and current
    TestFlight builds keep signing in with Apple unchanged.
- [x] **P2 — Android app shell, sync and CI**
  - Merged [PR #48](https://github.com/namarks/tres-fort-training/pull/48) and [PR #49](https://github.com/namarks/tres-fort-training/pull/49) wired Credential Manager Google sign-in, per-account encrypted snapshots, the Gradle CI build, shared run-plan fixtures and the public web OAuth audience.
  - Merged [PR #50](https://github.com/namarks/tres-fort-training/pull/50) delivered the Look C shell and Today/Calendar pass: aligned `TrainingTheme.kt` with `BrandPalette.swift`, bundled JetBrains Mono with WCAG AA contrast unit tests (`ThemeAccessibilityTest`), adopted Look C's 4-tab shell (`Today`, `Plan`, `Activity`, `Group`) with top-bar Calendar/`+`/Account, rebuilt Today (`Up next` navy hero with scheduled times, `WeekFort` tower chart, `Coming up` card, row bottom sheets, completed run/activity folding, and Log/Record routing for 0-exercise activities) and updated Calendar.
  - Verified live on 2026-12-01 against the deployed production API on a Google Play API 35 Pixel 9 emulator (`tresfort_play_api35`, signed with the registered device-test key): Credential Manager Google sign-in into an Apple-to-Google linked account, live `GET /api/state` sync, Today hero/WeekFort/Coming up, and Calendar projection all succeeded with zero errors.

  - Design options first, through the HTML mock kit in
    `docs/DESIGN-SYSTEM.md` (navy and orange, orange only for the next
    action and where you are). Decided by the owner on 2026-11-29: look C,
    "Android frame, Tres Fort inside": Material navigation bar, top app
    bars, pill buttons, back gesture and bottom sheets around the iPhone's
    cards, navy Up next row, Bebas Neue names and section labels
    (`design/mock-kit/android.mjs`). Colors come from the same tokens as
    `BrandPalette`/`Theme`.
  - The app lives in `android/` (Gradle, Kotlin, Jetpack Compose, minimum
    Android 9 so Health Connect is available): an `app` module and the pure
    `core` module of ported rules. It signs in with Google (P1), pulls
    `GET /api/state?since=&sets_since=` into an account-scoped local store,
    and shows Today and the calendar read-only. The calendar projection,
    program weeks and targets and block layers are ported first, with the
    shared fixtures.
  - A new CI check, `Android build + tests`, runs on a hosted Linux runner:
    lint, unit tests (including the shared rule fixtures) and a debug
    build. An emulator smoke journey joins the nightly release check.
    Merged [PR #64](https://github.com/namarks/tres-fort-training/pull/64)
    (2026-12-12) updated `scripts/ci-ios-scope.py` so `android/`-only PRs skip
    the iOS smoke and backend Vitest shards while keeping `plan graph` and
    `Android build + tests`.
- [ ] **P3 — Lifting on Android**
  - PR #48 wired the lifting runner, persisted UUID outbox, exact-slot
    recovery and rest notifications, verified across process restarts on the
    Pixel API 35 emulator ([run 46490478649](https://github.com/namarks/tres-fort-training/actions/runs/46490478649)).
  - Look C lifting runner pass: tactile `-`/`+` weight and rep steppers in
    JetBrains Mono, last-time context, exercise progress dots, catalog-backed
    Swap picker (`GET /api/exercises`), post-workout `workoutRecap`, unsynced
    set editing / flexible out-of-order focus, freestyle workout support, and
    mid-workout offline relaunch recovery fix.
  - Remaining for P3 acceptance: locked-phone rest notification check on a
    personal Android device.
  - Start or resume a workout, the set-by-set runner with rest timer (a
    notification while the screen is off), timed and cardio sets, warm-ups,
    supersets and circuits, swaps and corrections, finish with feedback.
  - Offline as on iOS: client UUIDs as idempotency keys, a durable outbox,
    account and epoch ownership, runner checkpoints with the same recovery
    rules as `RunnerRecovery` (a complete, previously live-certified plan
    before an offline start), and ordered workouts per date by
    `(date, slot)`.
- [ ] **P4 — Health Connect and activities**
  - PR #48 wired Health Connect imports, route consent, activity charts and
    manual entry; API tests cover source deduplication and sharing.
  - Look C Activity & Health Connect pass: grouped history cards with
    category filters and preserved `"Garmin <device>"` / WHOOP strain
    wording, Material 3 `DatePickerDialog` and searchable `Sports.labels`
    picker for manual logs, recorded-run laps/splits and heart-rate
    recovery, ride power zones & best efforts, private WHOOP daily
    recovery (`GET /api/me/recovery`), delete-activity confirmation for
    manual/FIT/recorded runs, upgraded route/series charts and completed
    workout recap, plus fixing hardcoded `'ios'` audit actors across
    freestyle, manual activity, profile, and coach-code endpoints.
  - Verified live on 2026-12-01 on `tresfort_play_api35` against the deployed API: live activity history grouping, ride detail with 7-zone power, best efforts, private route loop, and speed/HR series charts all rendered cleanly with zero errors.
  - Remaining for P4: live Health Connect permission and route consent
    verification on a personal Android device.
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
- [x] **P5 — Plan changes on the phone**
  - PR #48 wired date assignment, moving and skipping, date-only editing, the
    workout editor, weekly schedules and run-step prescriptions.
  - Look C Plan editing pass ([PR #53](https://github.com/namarks/tres-fort-training/pull/53)): Material 3 `DatePickerDialog`s replacing
    hand-typed `YYYY-MM-DD` fields for date and move-to-date, `schedule.times`
    reminder editing via Material 3 `TimePicker`, Blocks & Events view
    (`plans.meta.program` and `plans.meta.race`, preview & save via
    `POST /api/plan/program/build`, end block with optional `keep_week`),
    and Look C `WorkoutEditor` with workout deletion, superset-safe exercise
    reordering, and superset/circuit authoring (`PUT /api/workouts/:id/groups`).
  - Verified live on 2026-12-01 on `tresfort_play_api35` against the deployed
    production API: versioned `PUT /api/plan/schedule` reminder write and clear
    (`v361 → v362 → v363`), Workouts library, and Block tabs all worked cleanly.
  - Change, skip or move a date, add to a day, one-time workouts, workout
    and slot editing, the weekly schedule and the run step editor, matching
    the iPhone's Plan tab. Deep plan design stays on the web.
- [ ] **P6 — Run recorder**
  - PR #48 wired the foreground recording service, local recovery, TCX upload
    and optional Health Connect export.
  - Hardening and Look C pass: added partial `PowerManager.WakeLock` while
    actively recording or in recovery HR, throttled 1-second SQLite checkpoint
    writes via `RunCheckpointPolicy` while publishing live 1s state over
    `StateFlow`, encrypted local `RunStore` v2 `runs.body` and `points_enc`
    rows via AndroidKeyStore AES-GCM (`SessionStorage`), and rebuilt
    `RunRecorderScreen` with Look C's navy live HUD, 52sp JetBrains Mono clock,
    step cue card, live recovery HR, and splits.
  - Merged [PR #62](https://github.com/namarks/tres-fort-training/pull/62)
    (2026-12-12) brought iOS run-recorder parity (PRs #56 and #57):
    25 Hz `TYPE_LINEAR_ACCELERATION` motion-backed auto-pause (`RunAutoPause`)
    with quiet-pause holding and bounded 6s cadence fallback, unit-aware spoken
    splits (`RunSplits`, Miles/Kilometers selector), fresh 30-second rolling
    current pace in the HUD, and ongoing notification priority (current pace
    for freestyle, remaining time/distance for planned steps, frozen clock
    while paused) with permit-guarded Pause/Resume actions.
  - Remaining for P6: real-device GPS, Doze, and Bluetooth heart-rate strap
    verification with the screen locked on a personal Android phone.
  - A foreground location service (Kotlin, independent of the screen)
    records GPS with auto-pause, a Bluetooth
    heart-rate strap (standard heart-rate service), planned steps with
    spoken cues and 3-2-1 beeps, laps per step, splits, heart-rate
    recovery and barometer climb where the phone has one. The run uploads
    as TCX to `POST /api/activities/recordings`, like the iPhone recorder,
    and is offered to Health Connect.
- [ ] **P7 — The rest of the app**
  - PR #48 wired member settings, group feeds and invites, provider connection
    confirmation, coach approvals, reminders, a widget, reports and deletion.
  - Look C Member, Group & local encryption pass: unified AndroidKeyStore
    AES-GCM local encryption (`SessionStorage.sealText`/`openText`) across
    `LiftStore`, `RunStore`, and pending `PlanScreen` edits (migrating legacy
    plaintext transparently); rebuilt `MemberScreen` with display name editing
    (`PATCH /api/me/profile`) and Athlete Thresholds (`GET/POST/DELETE
    /api/me/thresholds` + intervals.icu suggestions); rebuilt `GroupPanel` with
    Look C `Feed`, `Stats` (`7d`/`14d`/`30d` preserving `source_attribution`),
    and `Members` (`GET /api/groups/:id`, per-group nickname via
    `PATCH /api/groups/:id/members/me`, and leave-group via
    `DELETE /api/groups/:id/members/me`).
  - Verified live on 2026-12-01 on `tresfort_play_api35` against the deployed
    API: private groups list, Feed, Stats (`7d`/`30d`), Members, Account Profile,
    Run/Ride Athlete Thresholds & history, and Connections (intervals.icu, WHOOP,
    AI apps, with Garmin hidden pre-2026-12-08) all loaded cleanly.
  - Remaining for P7: live App Links verification with the Play-installed build's
    certificate and provider OAuth / coach approval return links on a real Android
    device.
  - Groups (feed, invites through App Links), connections (intervals.icu and
    WHOOP; Garmin no earlier than 2026-12-08 and behind the same switch as
    iOS), approving an AI coach connection from the phone, reminders,
    a home screen widget, problem reports and account deletion.
- [ ] **P8 — Google Play release**
  - PR #48 adds the [candidate build and Play release packet](../../../android/release/README.md),
    including local AAB signing and verification, store copy and data flows for
    the Play declarations. The listing and release tracks await owner setup,
    signed-candidate evidence and permission to upload.
  - Owner decision, 2026-12-12: wait to create `com.nmarkspdx.tresfort` on
    Google Play under an **Organization** developer account in 2027 (once the
    company entity and D-U-N-S number are ready) rather than publishing through
    a personal account first, skipping the 12-tester × 14-day closed-testing
    gate and avoiding a later app transfer. Google Cloud OAuth clients (web and
    device-test Android) are already configured, and CI builds an installable
    device-test APK (`tres-fort-android-device-test`) for any earlier hardware
    checks.
  - Internal testing, then production (or a closed test if desired), each
    upload on the owner's own written go-ahead. Store listing, Data safety
    answers, the Health Connect permissions declaration, foreground service
    declarations and the privacy page updated for Android.

## Execution frontier

- P1
- P3
- P4
- P6
- P7
- P8

## Dependencies

Within this plan, P1 and P2 can run side by side; P3 to P6
need P2's sign-in, sync and local store.

| Local phase | Relationship | Target | Reason |
|---|---|---|---|
| P1 | coordinates_with | plan:web-app | The web gateway gains Google sign-in and a linked-sign-ins setting. |
| P4 | coordinates_with | plan:sport-activities | Health Connect sports map onto the same sport names and loads. |
| P6 | coordinates_with | plan:run-recorder | Same upload, laps and recovery format as the iPhone recorder. |
| P6 | coordinates_with | plan:planned-runs | Follows the shared `run_steps` format and cues. |
| P7 | coordinates_with | plan:garmin | Garmin stays hidden until no earlier than 2026-12-08 and never reaches the coach. |
| P7 | coordinates_with | plan:bring-your-own-ai-coach | Mobile approval of a coach connection. |
| P8 | gated_by | external:google-play-developer-account | Needs the owner's Play Console account and each upload's go-ahead. |

## Next step

**Now (@owner, held for 2027):** Once the 2027 company entity and D-U-N-S
number are ready, set up the **Organization** Google Play Console account,
create `com.nmarkspdx.tresfort` with Play App Signing, register Play's
app-signing SHA-1 in Google Cloud and SHA-256 in `ANDROID_CERT_SHA256`, then
build and upload the first signed `.aab` (`android/release/build-bundle.sh`) to
**Internal testing** to run the remaining real-phone hardware checks (Health
Connect permissions/routes, locked-screen rest alerts, outdoor GPS/Doze + BLE
strap, and Play-signed App Links) before Production.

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
