# Classes on the plan

Slug: classes-on-the-plan · Status: active · Updated: 2026-12-13 · Theme: connected-training

## Goal

A member who takes yoga, pilates, barre, spin or any other studio class sees
it on their Tres Fort plan before it happens and as done afterwards, without
keeping anything up to date by hand and without an AI coach. Booking stays
in the studio's own app; Tres Fort picks up what that app already leaves
behind. Done means:

- after a one-time setup, every class the member books shows on Today, the
  week and the calendar on its own, because the booking app or its
  confirmation email puts it in the phone's calendar and Tres Fort reads it
  from there; a moved class moves and a cancelled one disappears;
- a class is marked done on its own when a workout of that sport is
  recorded around its time (Apple Health, Garmin, `.fit`, WHOOP), with that
  workout's load; a class with no recorded workout asks one tap, "Went" or
  "Missed";
- the same works on Android, and where a booking platform agrees in writing
  to an official connection, its completed classes arrive directly; and
- a member whose bookings never reach a calendar can still add a class by
  hand, as the fallback.

The owner asked on 2026-12-13 whether Tres Fort could connect to studio
booking software such as Mindbody and Momence, and later that day said it
isn't realistic for members to keep their plan updated in Tres Fort, so the
plan leans on automatic routes. Research that day found that neither
platform offers a member login that shows upcoming classes at every studio:
Mindbody's Consumer API returns only past visits (at most three months back,
a day after consent) and its API terms forbid keeping its data longer than
48 hours or showing it with other companies' data for a commercial purpose;
Momence's Member API has upcoming bookings but every login belongs to one
studio. The phone's calendar and the member's watch already sit between
every booking app and the member, so they are the automatic routes. The
owner also asked to pursue an official connection in parallel, starting
with completed classes.

## Phases

- [ ] **P0 — Booked classes from the iPhone calendar, automatically**
  - First, check one real Mindbody, Momence and ClassPass booking each: does
    the class reach the iPhone's calendar with no extra step (an app
    setting, or a confirmation email that Gmail or Apple Mail turns into an
    event), and what do the events look like (title, location, calendar)?
    The answer decides the default setup and is recorded here.
  - One-time setup: the member allows Calendar access (iOS 17 and later
    asks for full access to read existing events), and the app shows the
    classes it found in the coming weeks, grouped by studio or calendar.
    The member confirms which sources are classes (a booking app's
    calendar, a studio name, class words such as yoga, pilates, barre,
    reformer or spin). From then on every new matching event is added to
    the plan automatically, with no tap; the member can turn a source off
    or remove one class.
  - Matching runs on the phone; only matched events leave it, as a class
    (date, start time, length, sport from `src/sports.ts`, studio from the
    event's title or location) tied to its calendar event, so a moved class
    moves and a cancelled one is removed on the next read. Classes are
    one-off entries on their dates and never change the weekly schedule.
    The class is stored on the server, so the web, Android and coach tools
    can see it. Server half built: migration 0083 `planned_classes` (date,
    time of day, length, sport, title, studio, went or missed), kept outside
    the versioned plan tree so frequent calendar syncs don't bump the plan
    version; `PUT /api/classes/calendar` reconciles one window of dates
    (keyed by a digest of the calendar event, so its identifier stays on
    the phone), `PUT /api/classes/:id/attendance`, `DELETE /api/classes/:id`
    (stays removed through later syncs), and `classes_since` on
    `/api/state`. iPhone half built for TestFlight only (App Store builds
    leave it and the Calendar purpose string out): Profile → "Classes from
    your calendar" asks for full Calendar access, lists studios and
    calendars holding class-shaped events (class words such as yoga,
    pilates, barre, spin) and an "Other class words" switch; the chosen
    sources stay on the phone per account (`ClassMatching`, pure and unit
    tested). Matching classes sync on launch, on return to the app and on
    every calendar change. Today shows a Classes card (today's classes,
    "Did you go?" Went or Missed once one ends, and the coming week), and
    a class can be taken off the plan. Left: the booking check, a device
    test on TestFlight, classes inside Today's day list and the week view,
    then the web plan and the coach brief.
  - Gated on the owner's go-ahead for the new permission, its purpose text
    and any App Store privacy answer it changes. Design first: mocks of the
    setup and of a class row on Today, from the mock kit
    (`docs/DESIGN-SYSTEM.md`), for the owner to pick from.
- [ ] **P1 — Finished classes marked done automatically**
  - A workout of the class's sport that starts within the class's window
    (from Apple Health, Garmin, `.fit` or WHOOP) marks the class done and
    gives it that workout's load; the watch's naming doesn't matter (the
    sport-activities P0 rule). Yoga and pilates already arrive as those
    sports today.
  - A class whose time has passed with no matching workout asks once on
    Today, "Went" or "Missed"; "Went" keeps a hand-logged session with the
    class's length and an optional effort rating (coordinated with
    sport-activities P3). A yoga or pilates workout with no class on the
    plan still shows as done, as any unplanned activity does.
- [ ] **P2 — Booked classes from the Android calendar**
  - The same rules through Android's calendar provider, in the Kotlin app.
- [ ] **P3 — Add a class by hand (fallback)**
  - For bookings that never reach a calendar: a quick "Add a class" (date,
    time, length, sport, studio, optional weekly repeat using the weekly
    schedule's reminder times) in the iPhone, web and Android apps, REST
    and a coach tool, so it works without AI. Shares P0's class record.
- [ ] **P4 — Completed classes from an official connection**
  - First candidate: Mindbody's Consumer API. A member connects their
    Mindbody account (OAuth, `PG.ConsumerActivity.Api.Read`), and verified
    visits confirm classes as attended, with the studio's name, or add them
    as done activities, never as a load (visits carry no length or heart
    rate). This covers members who don't wear a watch to class.
  - Gated on Mindbody confirming in writing that Tres Fort may keep visits
    and show them with its other sources, Mindbody's go-live review (up to
    30 days), its consumer pricing, and the owner's go-ahead. Mindbody's
    branding rules apply to any page that shows the data.
  - Like WHOOP and Garmin, the provider's data stays out of group views and
    coach tools unless its terms allow them.
- [ ] **P5 — Other booking platforms**
  - Momence (one studio per login today), ClassPass (partner-only Inventory
    API) or others, each only after the platform offers a member-side,
    multi-studio connection whose terms fit, and the owner chooses it.

## Execution frontier

- P0
- P4

## Dependencies

| Local phase | Relationship | Target | Reason |
|---|---|---|---|
| P0 | gated_by | external:owner-new-calendar-permission | Reading the phone's calendar is a new permission and may change the App Store privacy answers. |
| P1 | coordinates_with | plan:sport-activities#P3 | "Went" keeps the same hand-logged session P3 defines; whichever lands first builds it for both. |
| P4 | gated_by | external:mindbody-written-approval | Mindbody's API terms bar caching beyond 48 hours and combining its data with other sources without its agreement. |

## Next step

**Now (@agent):** P0's booking check (one real booking in each app, or
the owner's help with one) to tune the default matching, then classes in
Today's day list and the week view. Owner approved the mocks in
`design/mock-kit/screens/class-*.html` and chose to build P0 for
TestFlight on 2026-12-13. **Owner:** go-ahead for migration 0083 and a
Worker deploy, then a TestFlight build, and a device test of the setup
with a real booking.
**Owner:** send the outreach notes drafted in the 2026-12-13 thread to
Mindbody API Support (Consumer API: may Tres Fort store visits and show
them with other sources, and what does it cost) and to Momence (is there a
partner or multi-studio member connection). P4 starts only on a written
yes.

## Notes / open questions

- Forwarded confirmation emails, read by a Cloudflare email Worker, could
  reach studios whose booking apps don't write to the calendar. Not
  planned: every platform's email differs and it means handling members'
  email. Revisit only if P0 falls short.
- Where this sits against the earlier integration order (Strong/Hevy CSV,
  then Polar/COROS) is the owner's call.
