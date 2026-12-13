# Accountability Buddies

Slug: accountability-buddies · Status: active · Updated: 2026-12-13 · Theme: connected-training

## Goal

A member who drifts from their plan hears from a person they chose, at the
moment it can still change something. Done means a member can ask someone
from their groups to be their accountability buddy; the buddy has to accept;
the buddy gets a push notification the morning after a missed planned
workout, and on a workout day that follows a miss; and the buddy can answer
with one tap from a short fixed set of messages that the member sees on
Today and can reply to. Everything is decided by fixed rules from the plan
the member already keeps, works without an AI coach, and shares nothing but
whether a planned workout happened.

The owner (2026-12-13) found that a group's passive feed doesn't keep anyone
on plan until members are already engaged. This plan adds the active half:
a named person who is told when you slip.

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
  - Shared with [group experience](../group-experience-and-governance/plan.md)
    P2, whose reaction and workout notifications need the same sender and
    log. Android (FCM) follows the [Android app](../android-app/plan.md);
    until then an Android buddy sees alerts in the app only.
- [ ] **P1 — Pair with a buddy**
  - A member asks one person from any group they share to be their buddy
    (up to three buddies). The request is a notification and an in-app card;
    the buddy accepts or declines. Either side ends it at any time; the
    other side is told it ended, not why.
  - The member chooses what the buddy hears: a missed planned workout
    (default on), a push request on a workout day right after a miss
    (default on), a finished workout (default off), and whether the workout
    is named or called "a workout" (default named). Settings live on the
    pair (`buddy_pairs`), not in the versioned plan.
  - An active block in either direction (`group_member_blocks`) ends the
    pair; account deletion removes both sides. A pair does not need a
    shared group to continue once accepted, but a new request does.
  - Two members can each be the other's buddy; that is two pairs.
- [ ] **P2 — Alerts the morning after**
  - A pure rule module decides, from `projectCalendar` and the member's
    sessions and activities, whether yesterday's planned workout was done,
    moved, skipped, away (trip) or missed. Done: the planned session was
    completed, or another workout or activity was logged that day. Moved:
    the workout was set to another date. Away dates stay quiet. "Not today"
    tells the buddy "skipped" rather than "missed".
  - The hourly cron sends at the member's chosen hour (default 8 AM in the
    member's time zone): one notification per buddy per day that combines
    yesterday's miss with today's workout and the push request.
  - Today shows the stake under the day's list ("Sam hears tomorrow
    morning if this isn't done"), and a day row's ••• offers "Ask Sam for
    a push", which sends one now (at most once a day).
  - The buddy's Group tab leads with the people they back: this week
    planned against done, today's workout, and the last alert.
- [ ] **P3 — One-tap push and reply**
  - The buddy answers from the notification's actions or the Group card
    with one of three fixed messages ("You got this", "Go do it today",
    "Want company?"); the member sees it on Today and replies "On it" or
    "Not today". When the member then finishes, the buddy hears "Alex did
    it" if they sent a push that day, even when finished-workout alerts are
    off.
  - Fixed messages only: no free text, so no moderation or report flow is
    added. At most three pushes from a buddy per member per day.
  - Messages are append-only rows keyed by a client UUID (`buddy_nudges`),
    safe to retry like set logs.

## Execution frontier

- P0

## Dependencies

| Local phase | Relationship | Target | Reason |
|---|---|---|---|
| P0 | coordinates_with | plan:group-experience-and-governance#P2 | Both need the Worker's push sender and notification log; whichever lands first builds it for both. |

## Next step

**Now (@agent):** The iPhone half of P0 is in review: the app holds the
Push Notifications entitlement, registers its device token for the
signed-in app session whenever notifications are already allowed (the
Worker removes it at sign-out and account deletion), shows a server push
as a banner while the app is open, and TestFlight builds add Profile →
Notifications → "Send a test notification". The Worker side shipped in
[PR #65](https://github.com/namarks/tres-fort-training/pull/65). The owner
created the APNs key and turned on Push Notifications for the app id on
2026-12-13. After this merges, start P1 (buddy requests), which is where
the app first asks a member for notification permission.
**Then (@owner):** with a written go-ahead, apply migration 0082, set the
`APNS_KEY_ID` and `APNS_PRIVATE_KEY` Worker secrets and deploy the Worker,
then upload a TestFlight build (the new capability may need the targets'
Signing & Capabilities opened in the Xcode app on the Mac mini first) and
tap "Send a test notification". No production notification goes to anyone
but the member who taps it until P1 ships.

## Notes / open questions

- The mocks are in `design/mock-kit/screens/buddy-*.html` with fictional
  members. Options A and C were not chosen; A's phases are P0 to P2 here.
- Option C (free-text chat) is out of scope here. In-app messaging between
  members is user-generated content and needs report and block flows,
  unread state and a push per message; the
  [group plan](../group-experience-and-governance/plan.md) also excludes
  direct messages. Members already text each other; the alert is what's
  missing.
- Garmin and WHOOP: their data stays out of group views and every coach
  tool. A buddy never sees an activity, its source, heart rate, route,
  weight or load. Whether a Garmin- or WHOOP-only workout may silently
  count as "done" (suppressing a miss alert without naming it) needs a
  check against both providers' terms before P2 ships; until then such a
  day says nothing to the buddy rather than "missed".
- The coach (MCP) gets no buddy data and cannot send pushes; buddies are a
  person-to-person feature.
- Production APNs credentials, the new app capability, migrations and
  any production notification need the owner's separate authorization.
- Open: should a member be able to pick someone outside their groups by
  invite link (creating a pair, not a group membership)? Start with group
  members only, who already have the app and the block controls.
