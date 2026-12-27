# Plan on the web

Slug: web-app · Status: active · Updated: 2026-12-26 · Theme: platform

## Goal

A member signs in at `app.tresfort.app` on a laptop or desktop browser with
the same account as the iOS app and uses the extra screen space, mouse and
keyboard for two jobs. **Planning:** see lifting, runs, rides and other
sessions on one calendar, build and edit workouts and planned runs, set the
weekly schedule, and move, skip and assign dates. **Analysis:** look at trends
and progress across weeks and months in more depth than a phone allows. The
owner's reason (2026-11-01): planning and reviewing progress are easier with
more screen and a mouse. Every web feature works without AI and writes
through the same REST endpoints, versioned writers and audit trail as the app.

The web is not for training (owner, 2026-11-01). The iPhone stays the place
to train: the set-by-set runner, run recorder, Apple Health, iPad Station and
partner training are not web features.

## Phases

- [x] **P0 — Scope and owner setup**
  - Decided by the owner on 2026-11-01: the app stays iOS-only for now, and
    the first web version serves existing members signing in with Apple.
    Android may come later, so sign-in must stay replaceable (see notes).
    People may also sign up on the web first.
  - Done 2026-11-01: the owner created the Sign in with Apple Services ID
    `com.nmarkspdx.tresfort.web`, grouped with the app's primary App ID
    (`com.nmarkspdx.tresfort`), so the web and the app receive the same
    Apple `sub` and therefore the same account. Its domain is
    `app.tresfort.app` and its return URL is
    `https://app.tresfort.app/auth/apple/callback`.
  - The `tres-fort-web` Worker and its `app.tresfort.app` custom domain are
    created by its first deploy, which needs the owner's written go-ahead.
- [ ] **P1 — Sign in and see the plan**
  - Built first (gateway, sign-in and the read-only month calendar):
    - New `web/` package: a static single-page app (TypeScript, React,
      Vite) served by the `tres-fort-web` Worker's static assets
      (`web/wrangler.jsonc`). The same Worker is a thin same-origin gateway
      (`web/worker/gateway.ts`). It runs Sign in with Apple as a redirect
      with `form_post`, with a fresh state and nonce held in a 10-minute
      `__Host-` cookie. It keeps the app JWT in an `HttpOnly`, `Secure`,
      `SameSite=Lax` `__Host-tf_session` cookie that page scripts cannot
      read, for the JWT's own 60 days. `Lax` rather than `Strict`, because
      Apple's callback is a cross-site POST and the redirect into the app
      after it would not carry a `Strict` cookie. The gateway forwards
      `/api/*` to the API Worker over a service binding with the bearer
      added, only for requests carrying the page's own header from the same
      origin, and passes through only safe headers. It forwards reads only
      for now and never forwards the iPad Station link key. No CORS is
      opened on the API Worker. The gateway and cookie handling do not depend
      on the sign-in provider, so another provider later only adds a
      sign-in route.
    - API Worker: `/auth/apple` also accepts tokens for the non-secret
      `APPLE_WEB_SERVICES_ID` audience, requires the nonce the gateway sends
      to match the token's nonce, and refuses an authorization code with a
      web token. Native sign-in is unchanged.
    - Read-only screens: month calendar of planned and completed lifting
      and endurance sessions with away dates, the weekly routine, and a day
      panel with exercises, targets, supersets and planned run steps. The
      calendar runs `projectCalendarWindow` from `src/calendarProjection.ts`,
      and run steps use `src/runSteps.ts`, so the web runs the same code as
      the Worker rather than a third copy of those rules. Sign out works.
      A finished run workout shows as its run alone, as in the app
      (`finishedRunOf` and `matchingRun` in `web/src/model.ts`, mirroring
      iOS `PlannedRunRecord.matchingRun`), not as the workout and its run
      under the same name.
  - Still to do in P1:
    - A week view, and a link to delete the account (the existing
      `DELETE /api/me`). Plan version history is not shown to members
      (owner, 2026-11-03); see P2.
    - Preserve group invite codes through web sign-in as in the app.
  - The owner-directed 2026-11-12 follow-up adds web-first Run, At home
    (core, stretching or bodyweight circuit) and Custom creation, editable
    prescriptions, a repeating mixed week, and an iPhone handoff. Committed
    `npm run test:web-onboarding` journeys use the real local gateway and D1
    at 1280 and 800 px, including keyboard operation, failed reads, lost
    replies, schedule conflicts and cross-tab account changes.
  - First-run setup (owner, 2026-11-21: a new account landed on "Create your
    first workout" and went straight into workout details, with no setup;
    Nick picked mock A of two). A new account with no plan, opening the
    site's front door in a browser that hasn't finished or skipped setup,
    gets three optional steps, the web counterpart of member activation P5:
    "What does your usual week look like?" (seven weekday columns, each with
    the Add box by type, saved to the repeating week as it is added),
    "Working toward something?" (the Event form, with "build up to it with a
    training block" opening block setup after Finish), and "Bring in your
    workouts" (the P4 connection rows plus an optional AI coach row). Skip is
    always there. The step and the block choice live in `sessionStorage`, so
    a provider's sign-in returns to the step; "done" lives in `localStorage`
    per account; a plan made anywhere ends it. The empty Plan page offers
    "Set up my week" (`#setup`) beside "Create a workout". Rules are pure in
    `web/src/connections.ts`; `scripts/web-setup-journey.mjs` covers it at
    1280 and 390 px.
  - Writes from the gateway are audited as `actor='web'`, not `'ios'`
    (built with the first P2 write, below).
  - Released 2026-11-02 with the owner's written go-ahead: migrations 0059
    and 0060 were applied in production, then the API Worker and `tres-fort-web` on
    `app.tresfort.app` were deployed.
    The owner signed in with Apple there and saw their plan, which checks
    the shared Apple `sub` end to end.
- [ ] **P2 — Edit the plan**
  - Owner-directed onboarding follow-up (2026-11-12), coordinated with
    [member activation P6](../member-activation-and-adherence/plan.md#phases):
    calendar projection consumes program weeks; date cells and details show
    separate scheduled extras and their reminder times, deduplicating real
    sessions. Extra-only dates read Planned. Planned details use that week's
    target overrides; started/completed details do not acquire current reminder
    times or block overrides. Each extra opens its own workout editor. Projection and
    rendered calendar regressions cover the shared run-plus-core week.
    PR #444 merged
    on 2026-11-12; a web deploy remains separately authorized.
  - The next authorized audit slice finishes ordinary week authoring: a
    primary workout plus up to four separate workouts per weekday, independent
    optional times, explicit Save/Cancel and reviewed-version writes. A saved
    run or home routine opens its exact workout and can be added to selected
    weekdays without replacing the run already there. The iPhone handoff uses
    the shared calendar projection to show the next planned day.
    Guided creation stores account-scoped retry identities before sending;
    an acknowledgement followed by a failed read offers read-only recovery.
    A refused save requires refreshed state and explicit review of retained
    targets. `/api/me` now returns the caller's ID, and the API enforces the
    optional `X-TresFort-Account` header on saves and reads so another tab's
    account switch cannot redirect a planless draft. Deploy this API before
    the new web bundle; no migration or deployment is authorized by this work.
  - Owner-directed audit completion (2026-11-13), coordinated with member
    activation P7: Calendar offers explicit date-only versus saved-workout
    edit scope for an unstarted primary workout. The date-only path copies
    that date's effective targets and retains its account-bound retry ID
    through copy and assignment recovery. Existing one-time workouts remain
    date-bound. Scheduled extras retain explicit saved-workout scope; they
    need a cross-platform replacement contract before date-only editing can
    suppress the original extra safely. Routine review adds a step-through
    timer sequence and a duration breakdown that leaves untimed reps and
    pauses unknown. A saved repeating week introduces optional block and
    target-editing guidance without creating a block on navigation.
  - Built first (owner chose plan editing next on 2026-11-02): a Workouts
    view to create, rename, tag, add notes to, archive, restore and delete
    workouts; add exercises and warm-ups from a searchable catalog; edit a
    slot's sets, reps or rep range, hold or cardio duration, weight with its
    lb or kg unit, target RPE, rest and warm-up flag; replace, reorder and
    remove slots. Group members are editable, but their rounds and rests
    stay group-owned. The gateway forwards only those writes (an allowlist of
    method and path), each with the page's own origin and header and a JSON
    body of at most 64 KB. A web sign-in's app JWT carries `client: 'web'`,
    so the API records `actor='web'` on audit rows and plan versions; a
    session from before that claim is signed out once. Every write sends the
    version on screen; a 409 reloads the plan, closes any open form and says
    the plan changed elsewhere. Moving a slot after another was removed now
    works for the app too: a gap in stored indexes made the move a no-op.
  - Built next: supersets and circuits (tick two or more neighboring
    exercises, then set rounds, rest between exercises and rest after each
    round; edit, ungroup, move the whole group, and reorder exercises within
    it) through `PUT /api/workouts/:id/groups`, and moving workouts up and
    down the list.
  - Then the run step editor: a run's steps and repeats, each ending after a
    time or a distance with an optional pace (per mile or kilometer, by the
    browser's region) or heart rate range, checked with the Worker's own
    `parseRunSteps` and saved as the slot's `run_steps`. Stored distances and
    paces are kept exactly until their text changes; steps in a format the
    web can't read can only be removed.
  - Then the calendar: the weekly routine (a menu per weekday, or dragging a
    workout or Rest onto a weekday; each change sends the whole week with
    the plan version), single dates (choose another workout, move it to a
    later empty date, or make it a rest day, each checked against the
    date's `sessions.attempt` as the app does; past, started and
    away-without-training dates stay as they are), and away dates (add,
    edit only the changed fields, and remove, with the plan version).
  - Released 2026-11-03 with the owner's written go-ahead: the API Worker and `tres-fort-web` were deployed, which
    carries the editing above (#315, #319). No migration was needed.
  - That release also had a Plan changes view (every saved version, a
    field-by-field comparison with the plan now, and restore as a new
    version). On 2026-11-03 the owner decided the detailed change log
    confuses members and belongs in the back end, as the iPhone app had
    already done (#327), so the web view and its gateway route are removed
    (#329). Plan versions are still saved on the server, and the coach can
    still compare and restore them. Released 2026-11-03 with the owner's
    written go-ahead: `tres-fort-web`
    was deployed; the API Worker was not redeployed, since
    its code had not changed since the previous release. The live bundle no longer has
    the view, and the gateway answers the restore route with 405.
  - Create, edit and delete workouts; add, edit, reorder and remove exercise
    slots with target sets, reps, weight and lb/kg unit, RPE, warm-up flag,
    rest, and superset or circuit groups.
  - Planned run step editor with pace or heart rate targets.
  - Weekly schedule by dragging a workout onto a weekday (with a keyboard
    alternative); assign, move and skip single dates; add, edit and remove
    away dates.
  - Every write sends the reviewed plan version. A 409 conflict reloads the
    plan and tells the member it changed elsewhere (the app or the coach)
    before they reapply.
  - Race goal, training phases and deloads follow whatever REST
    [coach-free planning](../coach-free-planning/plan.md) adds; the web does
    not add its own endpoints for them. The race goal's REST landed with P3's
    Event page (2026-11-09), where the web sets it.
  - Blocks of weeks: the Block page designs one over the existing
    `PUT/DELETE /api/plan/program` (a grid of days, targets by week and a
    ramp for any workout). The owner, 2026-11-10: the web is the place for
    detailed block design ([progressive plans](../progressive-plans/plan.md) P4).
  - Then one Plan page (owner, 2026-11-15: one page instead of separate
    Calendar and Block tabs, without two calendars, and creating a plan
    should feel intuitive; the owner picked "Weeks, not months"): `#plan`
    (`web/src/PlanPage.tsx`, rules in `web/src/planWeeks.ts`) shows one
    calendar of week rows, from the block's start (at most four weeks back)
    through two usual weeks after it, with each block week labeled in its
    row. A date's panel keeps its date-only actions and changes a weekday
    in the block for this week, every week of the block, or this week and
    later; outside a block it changes the usual week's day. Block settings,
    targets by week and the retained-draft review moved into
    `web/src/BlockEditor.tsx`; date-only changes wait while the block has
    unsaved changes, since the server checks them against the saved block.
    With no block and an empty week, the page opens on "Make your plan".
    `#calendar` and `#block` still open it. No API change.
  - Then (owner, 2026-11-16: earlier weeks couldn't be put away and the
    calendar took over the page): the weeks scroll in their own box with
    the mouse wheel, under fixed weekday names; reaching its top or bottom
    adds four weeks there without moving the weeks in view, and "This week"
    goes back to the starting weeks with last week at the top.
  - Then (owner, 2026-11-16: the Plan page is busy and unclear, its bottom
    sections are text heavy, the iPhone handoff does not belong on it, and
    Workouts should be a tab of planning): Plan in the top bar holds two
    tabs, Schedule (`#plan`) and Workouts (`#workouts`,
    `web/src/PlanTabs.tsx`); the top bar no longer lists Workouts. "Plan
    week by week" and "Build up to an event" become one Training block
    button, whose form says what a block is before anything is saved. The
    "Take your week to iPhone" and "Build on your week" sections and the
    "Create another workout" button are removed, which retires the
    2026-11-12 handoff and the 2026-11-13 block guidance above. No API
    change.
  - Then (owner, 2026-11-16, picked from three mocked options: the usual
    week was shown twice, as calendar rows and as seven "Your usual week"
    cards over a row of workout chips whose purpose was unclear): the
    repeating week is the calendar's first row, "Every week", in the same
    seven columns as the dates and fixed above them while the weeks scroll
    (`web/src/EveryWeek.tsx`). Choosing a day in it opens "Every Tuesday"
    beside the calendar: the day's workouts with a time each, Remove, Make
    main, and a searchable list to add a workout, run or activity. It saves
    through the same `PUT /api/plan/schedule` write. The seven cards, the
    chip row and dragging a chip onto a day are removed; "Add to my week"
    from a workout opens its form at the top of the Schedule tab. No API
    change. Away dates open from a button beside "This week" instead of
    a section under the calendar, a date planned, emptied or skipped on
    its own is marked "This date only", a chip keeps its time on its own
    line, and the Workouts tab names the days each workout is on
    (`workoutWeekdays` in `web/src/scheduling.ts`).
  - Then (owner, 2026-11-16: the repeating week and training blocks
    "don't interact well"; editing the week must not override a running
    block, standing weekly items such as a nightly core routine or a
    weekly game sit apart from the block, and block management belongs in
    its own tab; the owner approved the mocked model): a block sits
    beside the repeating week. Plan has three tabs, Schedule, Block
    (`#block`, `web/src/BlockPage.tsx`) and Workouts.
    - A block that lists its own workouts (`program.workout_ids`) is
      layered: the top row holds what repeats every week and carries on
      during the block, and the block holds only its own workouts and
      their targets by week. Neither edit reaches the other. Stored block
      weeks still hold the whole day (the block's entries first, then the
      repeating week's), so `weekPatternOn`, the Swift mirror, the parity
      fixture and released iPhone builds read them unchanged;
      `layerProgram` (`src/programLayers.ts`) rewrites them whenever the
      plan's meta is written. A block without `workout_ids` (older ones,
      the event builder's, the iPhone app's) keeps its own weeks as before
      and the Block tab offers to sort it.
    - Starting a block: tick what it trains (each weekday's main workout
      is ticked, what sits beside it is not) and add any other workout on
      a day. `PUT /api/plan/program` takes an optional `schedule`, so the
      block and the week its workouts leave are one plan version.
    - The Block tab: the block's workouts by week, each with what its week
      asks for; a workout's days for every week; week labels, copy down
      and a lighter week; targets by week and ramps; one week of a planned
      run's steps (kept in the block's draft, the workout's own steps
      unchanged); what carries on every week beside it; start over when
      it ends. End block keeps one week going every week (`DELETE
      /api/plan/program?keep_week=`: its days go into the repeating week
      and its targets are saved to its workouts) or just ends it.
    - The Schedule tab shows a running block's name and week with a link
      to it, marks block workouts on their dates with what the week asks
      for, and a block date's panel changes that date only. The top row
      reads "Fills every week below" with no block and "Carries on beside
      your block" while a layered one runs.
    - A reminder time may belong to a workout only a block week holds on
      that weekday, and a schedule write that does not name it keeps it.
    - Known limits: a day shows at most five entries, and the repeating
      week's are the ones cut; a client that does not know the list
      cannot take a repeating-week entry off one block week (the next
      write puts it back); a block workout also placed in the repeating
      week shows only outside the block; keeping a week is refused while
      a workout it would change is in progress. It needs an API release
      before the web one.
  - Then (owner, 2026-11-17, on the released block start: the tick list
    did not say whether it placed workouts or named kinds of training,
    there were two ways to start, the event one left Plan for Analysis,
    the screen after starting was "a little overwhelming", and an empty
    day offered only saved workouts; the owner picked the mocked "guided,
    three questions" option): starting a block is guided, and a day takes
    a workout by type. Web only, no API change.
    - One Start a block button opens three steps
      (`web/src/BlockSetup.tsx`, on the retained new-block draft): what
      it is for (an event with its date, which sets the number of weeks so
      the event's week is the last, or a number of weeks), one week of it
      (two rows over the weekdays: the block's own workouts, and what
      repeats every week and carries on; a workout moves between them,
      and "+ Add" on a day makes one), and how it builds. An event is
      saved first (`PUT /api/plan/race`), then the block and the week its
      workouts leave in one more version; a block for a number of weeks is
      still one version. The Schedule tab's start cards point here.
    - "Builds by" (`web/src/blockBuild.ts`, pure): each block workout is
      the same every week, adds an amount each week (reps, load, sets or
      time for a lift or a timed routine; repeats, minutes or distance for
      a planned run), or is set by hand, with every third, fourth or
      fifth week easier at 80% of the week before (every fourth by
      default in a block of four weeks or more). A rule writes ordinary
      week targets, so nothing new is stored: the rule shown later is
      read back from the weeks, and one that no longer fits reads "I'll
      set each week myself". Rules are a starting point and any week can
      still be changed by hand, as coach-free planning requires.
    - The Block tab after starting is one table (workout, day, builds
      by, weeks) with an Easier week choice. A changed rule refills from
      the current week on and waits for Save changes like any block
      edit. Name, start, adding or removing a week or a workout and
      starting over are under "Change the setup"; a workout's own week
      numbers open when one of its weeks is chosen, with the percent
      ramp folded away; what repeats every week beside the block is one
      line with a link to Schedule.
    - The Add box (`web/src/AddWorkout.tsx`, rules in
      `web/src/addToDay.ts`) follows the iPhone composer's types: Run
      (easy, tempo, intervals or long, how long or how far, an optional
      heart rate or pace range, or the full step editor), Ride and Swim
      (named "60 min ride" so a synced one counts as it), Lift (search
      and add exercises), At home (the guided routines), Other (an
      activity by name) and Saved. One save makes the workout and places
      it; the same run or activity is used again instead of copied. Each
      write of that save names the plan version the one before it left,
      so a change made elsewhere in between answers with a conflict and
      is never written over. A save that made its workout and could not
      place it is kept for the page with its choices: the next Add box
      opens on them and places that workout, never a numbered copy. It
      opens with an empty date in the Schedule tab, from a double click
      on any date to come, from "Make a new one" on a weekday of the
      repeating week, and from "+ Add" in the block setup. On a date it
      asks "just this date" or "every <weekday>".
    - Known limits: on one date a choice replaces the date's main
      workout (a second workout on one date still needs the shared
      contract under Later); Lift has no starter lists yet; a rule
      applied partway through a block is recognized while that week is
      the current one and reads as set by hand afterwards; so does an
      amount smaller than the steps a load moves in (2 lb on a 5 lb
      step), once the block is saved and opened again.
  - Then (owner, 2026-12-15, on the released guided start: the second
    step read as picking a run for each weekday and did not say the
    program could build over its weeks, and the third only let an amount
    go up by a fixed step; the owner asked for days such as Monday,
    Wednesday and Friday, a target to build to, and a starting and an
    ending pace, "less rigid, but still intuitive", and picked the
    mocked "start and finish, then check" option): the second and third
    steps of building a program are rebuilt. Web only, no API change,
    nothing new stored.
    - Step 2, "What will you build?" (`web/src/BuildStep.tsx`): one row
      per workout in the program with its days as toggles, where it
      starts and where it should be by the last building week (time or
      distance for a planned run, with an optional pace or heart rate
      that moves from a start to a finish too; reps, load, sets or time
      for a lift or a timed routine), and how the weeks in between go:
      even steps, hold two weeks then step up, or set each week by hand.
      Each row shows its weeks as it is typed, and a chart beside the
      rows shows the running in each week. Across the program: an easier
      week every third, fourth or fifth week, and for an event a lighter
      last week (about 60% of the peak, the default from three weeks up)
      or the last week kept in the build. What repeats every week sits
      in its own strip, and "Build this too" moves one into the program.
      New workouts are added by type with the Add box.
    - The rule (`web/src/blockBuild.ts`, kind `to`, pure): the first
      building week is the start as typed and the last one the finish as
      typed; an easier week is 80% of the building week before it and
      keeps that week's pace; a pace is kept as a small range around the
      typed pace, as wide as the run's own, rounded to 5 seconds a mile
      or kilometer. It writes ordinary week targets and run steps, like
      the rules before it.
    - Step 3, "Check each week" (`web/src/ProgramCalendar.tsx`): the
      whole program as a calendar, weeks down and days across (a list by
      week on a phone), with what repeats every week shown dashed and
      the event on its date. A workout opens that week: its amount and
      pace, for that week only or with the weeks after building on from
      it, and its days in that week. Weeks changed by hand carry a dot,
      stay in the retained draft (`web/src/programmingDrafts.ts`) and
      are laid over what the rules fill, so going back to step 2 does
      not lose them.
    - Known limits: a week's numbers belong to the workout, so the same
      run on two days of one week shares them (two different runs need
      two workouts); a week opens from its workout, with no dragging
      between days; a lift's other exercises move by the same amount as
      its first, and one exercise's own weeks are still changed on the
      Training program tab after starting, as is "Edit all steps" for a
      run.
  - Then the coach handoff (owner, 2026-12-15: "for a lot of people,
    this might be easier to do with an AI and have this fill it in", with
    the builder still whole without one): the member copies a prompt into
    their own AI app, which saves through its own connection, and the web
    shows what it saved. Web only: no API change, nothing new stored on
    the server, and nothing here calls an AI.
    - The prompt (`web/src/coachPrompt.ts`, pure): for a program still
      being set up, its goal and dates, each workout from its start to
      its finish with its days, every week of a workout changed by hand,
      what repeats beside the program and is to be left alone, the
      member's own words, and how to save (read the plan, then one
      `set_program` that lists only the program's own workouts). For a
      saved program, which program, the week it is in, and the one
      change asked for. It names workouts as the page does and carries
      no ids, no completed activities and nothing a provider supplied.
    - Step 2 offers "Have your coach draft it" (`web/src/CoachHandoff.tsx`):
      a box for the member's own words, the prompt to read and change,
      Copy the prompt, and whether an AI app is connected (with the way
      to Settings when none is). Copying writes nothing; the words and
      the time of the copy stay in the retained draft. Back on the page
      the plan is read again, and a program saved meanwhile takes the
      draft's place.
    - The Training program tab marks a program whose newest save came
      from an AI app (the plan's history names the writer; a later
      change by the member on any device takes the mark off) until the
      member chooses Looks good, kept in this browser. "Ask your coach"
      there composes the ask for a change, with ready-made ones.
    - Known limits: the prompt is copied, with no button that opens an
      AI app (the links those apps accept are not documented and could
      not be tested here); the mark says when the coach saved, not what
      it said, because the history holds a fixed note for each save;
      there is no "Remove it" beside the mark (End program does that);
      the coach cannot see a draft that is still in the browser, so an
      ask is only offered for a saved program; and the wording of the
      `set_program` tool itself is unchanged, since that needs an API
      release.
  - Then the same calendar and start-to-finish rows on the Training
    program tab of a program that is running (`RunningBlock` in
    `web/src/BlockPage.tsx`), in place of the table of weeks and its
    "Builds by" column. Web only, no API change, nothing new stored.
    - A saved program holds its weeks, not the rule that filled them, so
      each workout is read back from them (`readBuild` in
      `web/src/blockBuild.ts`, pure): this week's amount and pace as the
      start, the last building week's as the finish, and even steps or
      hold-then-step, whichever its weeks follow. A week that does not
      follow is marked as set apart, and a workout most of whose weeks
      are apart reads as set week by week.
    - "How it builds" (`web/src/BlockBuilds.tsx`): a row per workout in
      the program with its days and where it goes from this week to the
      last building week. Change opens the same start, finish and "in
      between" fields as the setup, shows the weeks as they would be
      filled, and writes them only on "Fill weeks N to M": from this
      week on, so the weeks already done keep what they asked for, and
      only the amount or only the pace when just one was changed. Days
      change from this week on, and the easier-week choice moves the
      easier weeks still to come.
    - "Week by week" (`web/src/ProgramCalendar.tsx`, shared with the
      setup): this week marked, the weeks done dimmed, what repeats
      every week dashed, the event on its date. A workout opens that
      week: every number it has that week and its pace, its days in that
      week, "Build weeks N+1 to M on from this week", and for a week set
      apart, "Back to how it builds". "Edit every step" of a run and
      each exercise's own weeks open from there. "Edit week" holds the
      week's label, Make week lighter and the copies to later weeks.
    - Nothing is written until Save changes, as before; Change the
      setup, End program, sorting an older program and the coach's mark
      and ask are unchanged.
    - Known limits: easier and event weeks are told by their labels, so
      a week whose label was changed reads as a building week; a fill
      from a later week draws the line again from that week, so a
      program read back and filled can differ by a rounding step from
      the one first built; a program made on the iPhone or by the event
      builder (no list of its own workouts) gets the calendar and the
      week editor without the rows or a week's days; a week's numbers
      still belong to the workout, with no dragging between days.
  - Then one build for the whole program (owner, 2026-12-15, on the
    start and finish typed for each workout: "it's weird to have an end
    of period target for each individual exercise. Sometimes that might
    be what users want", such as a 6 minute mile and a 350 pound squat,
    "but in other cases they have an overall goal and want each exercise
    to support that goal in aggregate"; picked from two mocked options,
    the other being a job for each workout with no numbers typed). Step 2
    of building a program is now "How much will the program build?". Web
    only, no API change, nothing new stored in a saved program.
    - The whole program is set once, in one card above the workouts: the
      running each week from week 1 to the peak (Hold, +20%, +40%, +60%,
      or the peak typed as hours and minutes, miles or kilometers; +40%
      until the member says), how the lifts and routines build (stay as
      written, a step every other week, a step every week), and the
      easier and event weeks, which moved here.
    - Each workout says how it builds: "With the program" (the default),
      "Its own target" (the start, finish, pace and "in between" fields
      as before), or "Stays as written". A workout whose draft already
      held a typed build keeps it as its own target.
    - The rule (`web/src/sharedBuild.ts`, pure) turns the program's
      build into an ordinary start-to-finish rule for each workout that
      follows it, so the filling, step 3, the save and the read-back on
      the Training program tab are unchanged. The runs that follow the
      program share what is left of the peak week once the runs with a
      target of their own and the ones that stay as written are counted,
      each growing its main step, or its repeats, by the same multiple.
      Where a week cannot be added up (runs by time beside runs by
      distance, or a peak typed in the other one) each run grows by the
      multiple asked for. A run never shrinks in a program asked to
      build, and never grows past four times. Lifts stay as written
      while a run follows the program, and otherwise take a step every
      other week; a step every week moves the load where one is written,
      else the first number.
    - The coach prompt says the overall build in one line and marks a
      workout with a target of its own, so an AI app reads the same
      intent.
    - Known limits: only the amount is shared, so a run's pace stays as
      written unless the run has its own target; amounts round to whole
      minutes, quarter miles or kilometers and whole repeats, so the peak
      can come to a minute or two off the one typed, and the card says
      what the runs come to; rides and swims do not build yet; the
      "How it builds" rows of a running program are still one per
      workout, with no overall control there; the mocked "job for each
      workout" option, which would size each workout from the goal with
      no numbers typed, is not built.
- [ ] **P3 — Trends and progress**
  - Equal in importance to plan editing; it can run alongside P2 once P1 is
    in.
  - Desktop redesign (2026-12-13, repository only). Plan, Activity and
    Progress are the primary destinations. The account menu holds Settings,
    sign out and, for the owner, Members and Diagnostics. Plan → Training
    program (`#block`) shows a four-week example alongside a repeating
    workout before setup. Activity starts with one month of history grouped
    by week. Opening a session reveals the record and a compact session
    list. Progress (`#analysis`) leads with consistency and training time.
    Selecting a week or month opens its session links. Totals, highlights
    and calculations expand on demand. Strength, Training load
    (`#analysis/load`) and Event share horizontal navigation. Older links
    still work. This replaces the original layouts described below.
  - Desktop [accountability buddies](../accountability-buddies/plan.md)
    (2026-12-14, repository only). The header places Buddies beside the
    account menu and counts requests and messages that need an answer.
    On the current date in Plan a member can ask for encouragement and reply.
    Buddies (`#buddies`) handles invitations from shared groups, alerts,
    weekly progress through today, encouragement and per-person sharing.
    The two-account browser journey uses separate sessions and retries a
    lost acknowledgement. Release requires migration 0084, the API Worker
    and then the web Worker. External push delivery remains off by default.
  - Built first (owner, 2026-11-08: a scrollable Activity page beside the
    calendar): an Activity page (`#activity`, `web/src/ActivityPage.tsx`)
    that follows the iPhone Activity tab's one-page redesign
    ([app-design-pass](../app-design-pass/plan.md) P10). It shows this week
    on the navy key card (time trained, sessions, distance, strength time,
    load, a bar per day split into strength, endurance and sports, the week
    streak and the change from this time last week), highlights from the last
    30 days (fastest run pace over a mile or more, longest run, a new
    heaviest working set), training time for each of the last eight weeks,
    and the whole history by month with filters for workouts, runs, rides,
    swims, walks and other. Choosing a session shows its record beside the
    list: an activity's distance, time, pace, heart rate, power, climb,
    calories, load with its method, effort and source, with its route and
    charts; a workout's sets by exercise; a hand-logged activity's time,
    heart rate, calories and notes. `web/src/activity.ts` ports the app's
    `ActivityHistory`, `ActivitySummary` and `ActivityHighlights` rules, so
    the web counts the same sessions the same way, and lists a finished run
    workout once, as its run (`matchingRun`). Everything comes from
    `GET /api/state`; no API change.
  - Then (owner, 2026-11-08: show more than the title, such as the map, and
    keep the member oriented while scrolling): each history entry is a card
    with its kind, date and source, its headline numbers (distance, time,
    pace or speed, average heart rate and load; a workout's sets and time and
    each exercise's best set; a logged activity's time, heart rate, calories
    and notes) and, for a run, ride or walk with a GPS track, the route's
    shape, fetched only as the card nears the screen and kept for the visit.
    The filters and a month jump stay pinned while scrolling, each month's
    header sticks under them with its sessions, time and run distance, a
    divider opens each week with its own totals, and a "This week" button
    returns to the top. Cards and the record panel call out records set as
    of that day (owner, 2026-11-08): the longest run, ride, walk, hike or
    swim yet, or in 90 days once there are three earlier ones to beat; the
    fastest run of a mile or more; and a lift PR, a working set heavier than
    any earlier set of that exercise as a physical load. A first-ever
    session sets none.
  - Then (owner, 2026-11-08: the web should be where members go deep on
    their data, not a side feature): an Analysis section (`#analysis`,
    `web/src/AnalysisPage.tsx`, rules in `web/src/analysis.ts`) beside the
    calendar, workouts and Activity, with its own side list of pages. The
    owner chose a direction of Overview, Strength, Running and rides,
    Recovery (WHOOP, only when connected) and Records pages sharing one date
    range and a comparison with the period before, and picked Overview
    first. Overview takes 4, 12, 26 or 52 whole weeks ending this week, or
    all time, and compares with the same days the range's length earlier.
    It shows training time, sessions, run (else ride) distance, training
    load and working sets with their change; fitness, fatigue and form from
    each session's shown load (`effective_load`; 42- and 7-day exponential
    averages, form their difference, as intervals.icu shows them), with the
    day's sessions on hover or arrow keys and links that open a session on
    the Activity page (`#activity/<key>`); training time by week (by month
    past 60 weeks) split into strength, endurance and sports; and where the
    time went (lifting, each endurance kind, each sport) against the period
    before. Lifting has no load, so the fitness lines leave it out and say
    so rather than estimate one. The chart names where its loads came from
    ("Garmin Forerunner 945"), as Garmin's terms ask, and nothing on the
    page uses AI. Each chart can be read as a table. A Methodology page in
    the Analysis side list (`#analysis/methodology[/<section>]`; owner,
    2026-11-08: one page for every derived stat and analysis figure, not
    one per page) explains how everything Très Fort works out is
    calculated: sessions, time, pace and distance, ranges and comparisons,
    working sets and loads across units, training load and its methods,
    fitness, fatigue and form, records and highlights, planned run laps and
    sources. It links the research behind the fitness model (Banister 1975;
    Morton, Fitz-Clarke and Banister 1990; Clarke and Skiba 2013) and its
    limits (Hellard and colleagues 2006). Overview, the Activity page's
    highlights and an activity's load link to their section. Each new
    Analysis page adds its figures there. Everything comes from
    `GET /api/state`; no API change.
  - Then (owner, 2026-11-09: see progress toward a specific event, chosen
    ahead of Strength): an Event page (`#analysis/event`,
    `web/src/EventPage.tsx`, rules in `web/src/event.ts`) where the member
    sets, edits and removes their goal event (name, date, type, distance and
    an optional goal time) through coach-free planning P1's race REST, with
    no AI involved. It shows the countdown, goal time and goal pace, the
    block week the plan is in today and the event's week in it, the training
    phase when one is set, and a finish estimate: each recent run or swim
    carried to the event distance with Riegel's formula (a ride at its
    average speed), the best of the last six weeks named with the session it
    came from, and each week's best over twelve weeks against the goal.
    Distance by week for the event's sport carries the week's longest
    session beside the event distance; a multisport event shows time in each
    sport instead, and a type Très Fort can't map to sessions (a biathlon)
    shows the plan and fitness only. Fitness, form, sessions a week and the
    longest recent session follow, and once the date passes the longest
    session on the day is shown against the goal. The Methodology page's
    "Your event" section explains each figure and cites Riegel (1981).
    Everything else comes from `GET /api/state`.
  - Then (owner, 2026-11-15: route previews looked broken without a map,
    use wide windows, show start and finish and replay the route): history
    cards draw their route on a muted, still Apple Maps (MapKit JS) map
    while near the screen; the record's route map marks start and finish
    and, the first time an activity is opened in a visit, a dot runs the
    route (skipped for reduced motion); at 1500 px and wider the Activity
    page shows summary, history and record in three columns. No API change.
  - Strength is implemented: searchable exercise history, comparable reps
    and holds, estimated maximum, and source-set links into exact workout
    correction. Broader volume/muscle summaries remain extensions, not a
    missing Strength page.
  - Progress now includes Running and rides, Recovery and Records. Running
    and rides compare weekly distance, pace or speed by session-average
    heart rate, best efforts and two sessions. Records lead to their
    underlying activities. Only a connected member can see their WHOOP
    recovery readings. The pages use the shared range and existing member
    APIs. A synthetic desktop and narrow-screen journey covers navigation,
    unavailable readings, comparisons, and the links back to Activity.
  - Still to do in P3: broader strength summaries,
    a custom date range, planned against done (needs the plan as it stood on
    each past date, since the calendar keeps no past schedule), the app's
    weight detail, and typing in an activity.
  - Session history with set detail; exercise history charts (top set,
    estimated max, volume) with hover detail and a chosen date range;
    weekly training volume and time by discipline; the consistency view;
    imported and manual activities, including typing in a run, ride, swim or
    walk.
  - Comparing periods (this block against the last, planned against done)
    and filtering by discipline or exercise, using existing history and
    volume endpoints first. New read endpoints are added to the Worker only
    where the existing ones cannot answer a chart, and the iOS app can use
    them too.
- [ ] **P4 — Profile and connections**
  - Built 2026-11-21 (owner: the web had no way to connect AI or any
    integration): a Settings top-bar item with two sections.
    - Connections: intervals.icu (where Zwift rides come from) and WHOOP
      connect, sync and disconnect from the web; Apple Health says it
      connects on iPhone only and links the App Store; the Apple Health group
      sharing switch. Garmin stays hidden until it opens to members (not
      before 2026-12-08). Status wording follows
      `docs/CONNECTIONS-UI-SPEC.md`: missing status is never shown as
      disconnected.
    - AI coach: lists AI apps with access by the name each registered with
      (`client_name` from `oauth_clients`), removes one or all, opens
      Claude's custom-connector form with Très Fort filled in (the same
      install link as the iPhone's "Allow and connect Claude"), links the
      website's ChatGPT guide, and shows the connector address to copy.
      Consent stays on the Très Fort approval page.
    - How web connect works: a web sign-in (`client: 'web'`) mints an
      intervals.icu or WHOOP state prefixed `web.`. The prefix is inside the
      stored state (or its digest), so it can't be added later. The provider
      callback then returns to `WEB_APP_ORIGIN/#settings/connections` with
      the completion secret in the fragment (never sent to a server) instead
      of `tresfort://`, and only the same web session can finish it. The
      gateway forwards `POST /connect/{intervals,whoop}/{start,finish}` to
      `/auth/...` with the same origin, header and cookie checks as writes,
      and its write allowlist gains the connection, sync, sharing and grant
      removal routes. No migration.
  - Still to do in P4: profile and units, training profile, data export and
    account deletion.
- [ ] **P5 — Release**
  - Privacy policy names the web sign-in cookie (no analytics or tracking);
    the website links to the web app; the owner approves the `tres-fort-web`
    deploy and the API Worker deploy that accepts the web audience.

## Dependencies

| Local phase | Relationship | Target | Reason |
|---|---|---|---|
| P0 | gated_by | external:owner-apple-web-services-id | Met 2026-11-01: the owner created the Services ID with its domain and return URL in Apple's developer account. |
| P1 | gated_by | external:owner-web-deploy-approval | Met 2026-11-02: the owner approved the first deploy in writing and signed in with Apple on `app.tresfort.app`. |
| P2 | coordinates_with | plan:coach-free-planning | Both add member-facing planning over the same REST endpoints; new endpoints land once and both clients use them. |
| P5 | gated_by | external:owner-web-deploy-approval | A new public site and an API Worker change need the owner's written go-ahead. |

## Next step

**Now (@owner):** Sign in on the web with a new account to see the
first-run setup, and connect intervals.icu from Settings → Connections. The
setup and Settings work (P1 setup, P4 Connections and AI coach, public
[PR #29](https://github.com/namarks/tres-fort-training/pull/29)) merged and
was released on 2026-11-22, the API first and then `tres-fort-web`.

**Next (@agent):** Continue P4 (profile, units, training profile, export,
deletion). The three new P3 pages still need a separately approved web release.

The rebuilt second and third steps of building a program (P2, owner's pick
of 2026-12-15: a start and a finish for each workout, then a calendar to
check each week, public
[PR #82](https://github.com/namarks/tres-fort-training/pull/82)) and the
coach handoff after them (a prompt copied into the member's own AI app, and
a mark on the program it saves, public
[PR #83](https://github.com/namarks/tres-fort-training/pull/83)) merged on
2026-12-15 and are not released, and neither are the same calendar and
start-to-finish rows on the Training program tab of a running program
(public [PR #84](https://github.com/namarks/tres-fort-training/pull/84),
merged the same day). One build for the whole program, shared among its
workouts (P2, owner's pick of 2026-12-15), is in review. All four are web
only and need no API release first: one release of `tres-fort-web` with the
owner's written go-ahead carries them.

The guided block start and the Add box by type (P2, public PR #13) were
released on 2026-11-19. Released on 2026-11-17 with the owner's go-ahead (API first, then the web
app, both from main after public PR #12): the Plan tabs, the repeating week
as the calendar's first row and the block beside it with its own Block tab
(public PRs #11 and #12), and the web parts of the core lifting pass in
public PR #9 (retained new-block and workout-detail drafts, workout-library
P0.15, and the reviewed lighter week, coach-free planning P2). Still to
check on the phone (TestFlight 89): a block date shows the block's
workout together with what repeats every week. Teaching the iPhone app the
block's own list is [progressive plans](../progressive-plans/plan.md) P7.

**Later (@agent):** Date-only replacement of scheduled extras, and a second
workout on one date from the Add box, still need a shared replacement and
lineage contract, as described in member activation P7. P3's remaining work and P4 keep their own scope.

**Release rule (@owner):** Deploy a compatible API before web bundles that
need its changed request shapes. Repository completion does not prove the
production web bundle or API version.

## Notes / open questions

- Not in scope: workout runner, run recorder, Apple Health import (a browser
  cannot read HealthKit), iPad Station, partner training, group feed, offline
  use and phone-sized layouts beyond "usable".
- The Android app uses Google sign-in only (owner, 2026-11-30). The web
  supports Sign in with Apple and gains Google sign-in under
  [Tres Fort on Android, P1](../android-app/plan.md#phases). Settings →
  "Sign-in methods" lets an existing Apple member link Google to their
  account before signing in on Android, and a Google sign-in with no
  account asks before creating one. Linking requires a signed-in
  member and a verified identity because email addresses can differ.
- People without an iPhone (owner reviewed 2026-11-16, decided to leave it
  for now; since 2026-11-29 [Tres Fort on Android](../android-app/plan.md)
  covers it, including Google sign-in on the web). Today they can create an Apple Account on the
  web, sign in here, plan and analyze, but the gateway refuses set logging,
  session lifecycle, uploads and Garmin, so training needs the iOS app or an
  AI coach, which the no-AI rule does not accept. Since 2026-11-21 they can
  connect intervals.icu and WHOOP from the web (P4), so workouts recorded on
  a watch, bike computer or Zwift reach their plan without an iPhone. Options sized then, in the order recommended: (1) Google
  sign-in with an identity table that lets one account hold several
  sign-ins, about two to three PRs; `users.apple_sub` is `NOT NULL` today.
  (2) Training on the web at phone size: log a workout, enter an activity,
  upload a `.fit` file and connect sources from the web, about five to eight
  PRs; this reverses the 2026-11-01 "web is not for training" scope and is
  weaker offline than the app. (3) A native Android app (Kotlin, Health
  Connect as the Apple Health equivalent) only on demand, starting with the
  run recorder and activity import. The iOS app is roughly 74,000 lines of
  Swift with no reusable code for Android, and Android would add a third
  copy of the calendar and program parity rules.
- Size estimate: P1 about three PRs, P2 five to seven (the largest), P3 two to
  three, P4 two. The Worker change is small because the REST API already
  covers planning, history and settings.
- A cheaper stopgap exists for Mac owners: making the iPad app available on
  Apple silicon Macs in App Store Connect. It does not reach Windows or
  Chromebooks, and the layout is the iPad's, so it does not replace this plan.
- Open source: the web app lives in this repository under the same license.
  It makes self-hosting more useful, since a self-hoster cannot easily ship
  their own iOS app.
- A future paid tier would most naturally be sold on the web; this plan adds
  no payments.
- Web sign-in sends Apple no authorization code, because Apple binds the
  code exchange to the Services ID and its own client secret, and the API's
  exchange uses the app's bundle ID. A web-only account therefore has no
  stored Apple refresh token. Deleting it still works and reports
  `manual_required` for Apple's side, as the app already does when no token
  is stored. Exchanging web codes too is a possible follow-up.
