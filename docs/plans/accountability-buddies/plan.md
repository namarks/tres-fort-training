# Accountability Buddies

Slug: accountability-buddies · Status: active · Updated: 2027-01-01 · Theme: connected-training

## Goal

A member who drifts from their plan hears from a person they chose, at the
moment it can still change something. Two people agree to be accountability
buddies and choose what to share with one another. Each buddy gets a push
notification the morning after a missed planned
workout, and on a workout day that follows a miss; and the buddy can answer
with one tap from a short fixed set of messages that the member sees on
Today and can reply to. Fixed rules use the plan the member already keeps.
Buddies can see planned workout status, weekly counts and optional workout
names. The feature works without an AI coach.

The owner chose one accountability experience on 2026-12-16. A person can
have multiple private one-to-one connections. Connecting to two people
never connects them to one another or opens a shared activity feed.

## Phases

- [ ] **P0 — Server push**
  - The Worker can send a push notification to a member's iPhone: the app
    registers its APNs device token per account (`push_tokens`, cleared at
    sign-out, account deletion and token rejection), and an APNs sender in
    the Worker signs with a token key held as a Worker secret.
  - One notification log (`notification_log`) records every send with a
    dedupe key, so a cron retry or a duplicate rule never sends twice, and
    enforces quiet hours (no buddy push between 9 PM and 7 AM in the
    recipient's time zone, from the `X-Device-TZ` the app already sends).
  - The app asks for notification permission only when the member sets up
    or accepts a buddy, reusing the reminder permission states (denied,
    Settings recovery). Until then it registers only when notifications
    are already allowed (for reminders), and TestFlight builds offer a
    test send in Profile that asks on the member's own tap.
  - The sender and log are the shared base for any later group
    notifications (the earlier
    [group plan](../abandoned/group-experience-and-governance/plan.md) was
    abandoned on 2026-12-14 in favor of this one). Android (FCM) follows the [Android app](../android-app/plan.md);
    the Android app has no Buddies screen yet, so until then an Android
    buddy uses the web.
- [ ] **P1 — Pair with a buddy**
  - A member sends one friend a one-use link, `https://app.tresfort.app/buddy#<code>`.
    With the app it opens on the review step. Without it, a page offers the
    App Store and the web app. The friend checks the
    name and asks to connect. The inviter reviews the request and accepts
    or declines. Each person chooses their own settings before any workouts
    are shared. Up to three buddies, including pending direct requests.
    Either person can end the connection. The other hears only that it ended.
  - The member chooses what the buddy hears: a missed planned workout
    (default on), a push request on a workout day right after a miss
    (default on), a finished workout (default off), and whether the workout
    is named or called "a workout" (default named). Settings live on the
    pair (`buddy_pairs`), not in the versioned plan.
  - An active block in either direction (`group_member_blocks`) ends the
    connection. Account deletion removes both directions and invite codes.
  - Show one card per connection. Preserve earlier one-way permissions
    until the participants explicitly change them.
- [ ] **P2 — Alerts the morning after**
  - A pure rule module decides, from `projectCalendar` and the member's
    sessions and activities, whether yesterday's planned workout was done,
    moved, skipped, away (trip) or missed. Done: the planned session was
    completed, or another workout or activity was logged that day. Moved:
    the workout was set to another date. Away dates stay quiet. "Not today"
    tells the buddy "skipped" rather than "missed".
  - The hourly cron sends at the member's chosen hour (default 8 AM in the
    member's time zone): one notification per buddy per day that combines
    yesterday's miss with today's workout and the push request. If that
    hour's check never ran, the next two that day still send it. The hour is
    8 PM at the latest: quiet hours would hold a later alert past its day.
  - On iPhone, Today shows one compact row per buddy below the day's list.
    Tap the info button to see when the buddy hears about a miss. While a
    reply is pending, ask for a push from details or the workout's •••
    menu. Otherwise the request is inline (once per buddy per planned day).
  - Buddies leads with people asking for a push and shows planned days
    completed this week, today's workout, and the last alert. The iPhone tab
    and the web link count what is waiting for an answer, so a request or an
    ask is visible without a notification.
- [ ] **P3 — One-tap push and reply**
  - The buddy answers from the notification's actions or the buddy card
    with one of three fixed messages ("You got this", "Go do it today",
    "Want company?"); the member sees it on Today and replies "On it" or
    "Not today". When the member then finishes, the buddy hears that they
    finished if they sent a push that day, even when finished-workout alerts
    are off. The hourly check sends it, and Buddies names the person; the
    lock screen shows only generic text.
  - Fixed messages only: no free text, so no moderation or report flow is
    added. At most three pushes from a buddy per member per day.
  - Messages are append-only rows keyed by a client UUID (`buddy_nudges`),
    safe to retry like set logs.

## Execution frontier

- P0

## Dependencies

None. (P0 used to coordinate with the group plan's notifications; that plan
was abandoned on 2026-12-14 and this plan is its successor for
encouragement between members.)

## Next step

**Now (@owner):** On a physical iPhone using TestFlight, open Profile →
Notifications → Send a test notification and confirm receipt. With a second
consenting member, exchange an invite link, review each member's sharing,
accept, request encouragement from Today, send a fixed message, reply and
end the pairing. Verify the updates disappear on both phones. Check
denied notification permission separately from delivery.

The private invitation migration, API and web release were recorded on
2026-12-16 and the iPhone changes reached TestFlight. Do not repeat the
migration based on this checklist. On 2026-12-26 the two-account local
browser journey passed through ending the pairing. The 99 focused Worker
tests also passed, including quiet hours and suppression. A synthetic
iPhone journey covers ending a mutual pairing. Physical acceptance remains
open. A personal test notification does not enable buddy pushes.

On 2026-12-28 every phase was compared with the Worker, web and iPhone code
and its tests. The code for P0 to P3 is complete. Three gaps were fixed: a
morning alert was lost for the day when its one hourly check did not run (or
daylight saving removed the chosen hour), an alert hour from 9 PM was
offered although quiet hours would drop its notification, and the iPhone
showed no sign of a waiting request or ask outside the Buddies tab. They
need an API and web deploy and a new TestFlight build. The boxes above stay open only for the
physical-device test and the notification approval below.

**Then (@owner):** External sends still need explicit production approval.
Only after that approval, confirm a real missed-day alert, quiet hours
and a cold-launch action on two consenting devices.

## Notes / open questions

- The invite link (2027-01-01) carries the code after the `#`, so the
  web app's server, its logs and link previews never receive it, and loading the page
  cannot use a code up. The page therefore can't name the inviter; only a
  signed-in preview does. An install can't carry the invite over: the friend
  returns to the page (its button uses `tresfort://buddy?code=`) or taps the
  link again. Sign-in and the welcome keep it. Android has no Buddies screen,
  so its link opens the page and then the web app.
- The link uses `app.tresfort.app`, not `tresfort.app`: App Store versions
  before 1.2 and TestFlight builds up to 93 claim `tresfort.app`, so they could
  open on the link and do nothing. Builds from 1.2's next one claim
  `app.tresfort.app/buddy`; older ones open the page. Until 1.2 is in the App
  Store, the version there has no Buddies, so the page's browser path is the
  one that works for a friend who installs.
- The iPhone and desktop clients use the same private buddy codes. Codes
  expire after 7 days, and preview reveals just the inviter's name.
  Confirmation activates two rows with a common connection ID. Older
  one-way requests stay separate. Profile → Shared activity preserves
  existing feeds on iPhone. Today handles asking and
  replying. Notification buttons require unlock and a fresh, visible event.
  In-app updates work with permission denied. P1–P3 stay open for release
  and physical-device acceptance.
- The desktop and shared API release on 2026-12-14 included migration
  `0084_buddies.sql`, the API Worker and the web Worker, with external
  buddy pushes disabled. The desktop calendar shows today's ask, reply
  and next alert time. Buddies handles requests, support and sharing.
  A repeat request to one person has a 24-hour cooldown. A reply can be
  sent through the following member day. The in-app feed works without
  notification permission. There is no browser push subscription.
- Keep `BUDDY_PUSH_ENABLED` unset. Setting it to `true` with
  configured APNs credentials enables external sends and requires explicit
  production notification approval. Events created while off stay in-app.
  Remove the flag to stop new sends. Retain the schema on rollback.
  Roll back clients first. Once direct connections exist, keep the API
  aware of them so pending requests, deletion and sharing remain consistent.

- The mocks are in `design/mock-kit/screens/buddy-*.html` with fictional
  members. Options A and C were not chosen; A's phases are P0 to P2 here.
- Option C (free-text chat) is out of scope here. In-app messaging between
  members is user-generated content and needs report and block flows,
  unread state and a push per message; the
  [earlier group plan](../abandoned/group-experience-and-governance/plan.md) also excluded
  direct messages. Members already text each other; the alert is what's
  missing.
- Garmin and WHOOP: their data stays out of group views and every coach
  tool. A buddy never sees an activity, its source, heart rate, route,
  weight or load. Whether a Garmin- or WHOOP-only workout may silently
  count as "done" (suppressing a miss alert without naming it) needs a
  check against both providers' terms; until then such a day says nothing
  to the buddy rather than "missed", and leaves the weekly count. The code
  and its tests enforce that today, so the question does not hold up P2.
- The coach (MCP) gets no buddy data and cannot send pushes; buddies are a
  person-to-person feature.
- Production APNs credentials, the new app capability, migrations and
  any production notification need the owner's separate authorization.
