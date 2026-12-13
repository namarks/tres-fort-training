# Classes on the plan

Slug: classes-on-the-plan · Status: active · Updated: 2026-12-13 · Theme: connected-training

## Goal

A member who takes yoga, pilates, barre, spin or any other studio class sees
it on their Tres Fort plan before it happens and as done afterwards,
whichever studio and booking app they use, without an AI coach. Done means:

- a member can add a class in a few taps (date, start time, length, sport,
  optional studio name), once or every week, and Today, the week and the
  calendar show it like any other planned activity;
- a class is marked done when a workout of that sport is recorded that day
  (Apple Health, Garmin, `.fit`, WHOOP) or with one tap, and its load comes
  from that workout or the member's effort rating;
- on iPhone, and later Android, classes the member's booking app or
  confirmation email put in the phone's calendar are offered as one-tap
  suggestions, and a moved or cancelled class follows its calendar event;
  and
- where a booking platform agrees in writing to an official connection,
  completed classes from that platform arrive on their own.

The owner asked on 2026-12-13 whether Tres Fort could connect to studio
booking software such as Mindbody and Momence. Research the same day found
that neither offers a member login that shows upcoming classes at every
studio: Mindbody's Consumer API returns only past visits (at most three
months back, a day after consent) and its API terms forbid keeping its data
longer than 48 hours or showing it with other companies' data for a
commercial purpose; Momence's Member API has upcoming bookings but every
login belongs to one studio. The owner chose "Add a class, then calendar"
and asked to pursue an official connection in parallel, with completed
classes as its first step.

## Phases

- [ ] **P0 — Add a class**
  - A class is an activity (a workout with no exercises) on a date with a
    start time, length, sport (`src/sports.ts`) and optional studio name,
    kept in Tres Fort. A weekly class uses the weekly schedule and its
    existing reminder times (`schedule.times`); a one-off class is pinned
    to its date like a one-time workout. A one-off date has no time of day
    today, so this needs one small migration.
  - Today, the week and the calendar show the class with its time and
    studio. It counts as done when a workout of its sport is recorded that
    day, whatever the watch called it (the sport-activities P0 rule), or
    with one tap, which keeps a hand-logged session with time and effort
    (coordinated with sport-activities P3).
  - The iPhone, web and Android apps, REST and a coach tool all add, move
    and remove classes, so the coach and the app stay at parity.
  - Design first: quick HTML mocks from the mock kit
    (`docs/DESIGN-SYSTEM.md`) for the owner to pick from, then simulator
    screenshots of the picked option.
- [ ] **P1 — Calendar suggestions on iPhone**
  - Opt-in Calendar access (iOS 17 and later asks for full access to read
    existing events). The member chooses which calendars to watch, or lets
    the app spot class words (yoga, pilates, barre, reformer, spin and the
    sport names). Matching runs on the phone; only a class the member
    accepts leaves it.
  - Each suggestion is one tap to add as a P0 class. The app remembers the
    calendar event, so a moved class moves, a cancelled one is offered for
    removal, and a declined suggestion stays declined.
  - Needs the owner's go-ahead for the new permission, its purpose text and
    any App Store privacy answer it changes.
  - Before building, check one real Mindbody, Momence and ClassPass booking
    each: does the class reach the iPhone's calendar by an app setting or an
    emailed invite?
- [ ] **P2 — Calendar suggestions on Android**
  - The same rules through Android's calendar provider, in the Kotlin app.
- [ ] **P3 — Completed classes from an official connection**
  - First candidate: Mindbody's Consumer API. A member connects their
    Mindbody account (OAuth, `PG.ConsumerActivity.Api.Read`), and verified
    visits arrive as completed classes with the studio's name, matched to a
    planned P0 class or added as a done activity, never as a load (visits
    carry no length or heart rate).
  - Gated on Mindbody confirming in writing that Tres Fort may keep visits
    and show them with its other sources, Mindbody's go-live review (up to
    30 days), its consumer pricing, and the owner's go-ahead. Mindbody's
    branding rules apply to any page that shows the data.
  - Like WHOOP and Garmin, the provider's data stays out of group views and
    coach tools unless its terms allow them.
- [ ] **P4 — Other booking platforms**
  - Momence (one studio per login today), ClassPass (partner-only Inventory
    API) or others, each only after the platform offers a member-side,
    multi-studio connection whose terms fit, and the owner chooses it.

## Execution frontier

- P0
- P3

## Dependencies

| Local phase | Relationship | Target | Reason |
|---|---|---|---|
| P0 | coordinates_with | plan:sport-activities#P3 | Marking a class done by hand keeps the same hand-logged session P3 defines; whichever lands first builds it for both. |
| P1 | gated_by | external:owner-new-calendar-permission | Reading the phone's calendar is a new permission and may change the App Store privacy answers. |
| P3 | gated_by | external:mindbody-written-approval | Mindbody's API terms bar caching beyond 48 hours and combining its data with other sources without its agreement. |

## Next step

**Now (@agent):** P0's mocks: an "Add a class" sheet from Today and the
week, and a class row before and after it's done, in light and dark, for
the owner to pick from.
**Owner:** send the outreach notes drafted in the 2026-12-13 thread to
Mindbody API Support (Consumer API: may Tres Fort store visits and show
them with other sources, and what does it cost) and to Momence (is there a
partner or multi-studio member connection). P3 starts only on a written
yes.

## Notes / open questions

- Forwarded confirmation emails, read by a Cloudflare email Worker, could
  reach studios whose booking apps don't write to the calendar. Not
  planned: every platform's email differs and it means handling members'
  email. Revisit only if P1 falls short.
- Where this sits against the earlier integration order (Strong/Hevy CSV,
  then Polar/COROS) is the owner's call.
