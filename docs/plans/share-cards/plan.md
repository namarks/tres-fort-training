# Share Cards for Stories

Slug: share-cards · Status: active · Updated: 2026-12-18 · Theme: platform

## Goal

A member can share a finished run, ride or lifting day as an Instagram
Story in a few taps, and the image shows off Tres Fort: what they did, how
it fit the plan, and where to get the app. Done means:

- Share on a finished activity makes a 1080 × 1920 image on the iPhone,
  either a sticker on a clear background placed over the member's own photo
  or a full card for when there is no photo.
- The member can send it to Instagram Stories directly, save it, or pass it
  to any app through the iOS share sheet. A `tresfort.app` link goes with
  it: through the share sheet it travels with the image, and for a Story it
  is copied so the member can paste it into Instagram's Link sticker. The
  link opens Tres Fort when it is installed and the App Store page when it
  isn't.
- Nothing about the run leaves the phone except the image the member
  chooses to share. The route's start and finish are cut off by default.

The owner asked on 2026-12-14 for Strava-, Runna- and Nike-style story
images, as marketing and to show off the app. He liked all four directions
from round 1 (poster, map, stats sticker, plan card) and found the sticker
over a photo the most attractive. He liked the plan card's idea but asked
for it to be tidied up. Mocks:
`node design/mock-kit/share-cards.mjs` (round 1) and `--round 2` (stickers
first, tidied plan card, the Share sheet).

## Phases

- [x] **P0 — Stats sticker and the Share sheet (iPhone)** (PR #77)
  - Share on an activity's detail (`DayAgendaView` focused on one
    activity) and on the run summary after recording. It covers runs, rides,
    walks and other workouts with a distance or a time. Lifting days follow
    in P3.
  - The stats sticker: the route as a line (when there is one), the date
    and name, distance, time, pace or speed, heart rate, and the fort with
    TRÈS FORT, on a clear background. It comes in white ink for dark photos
    and navy ink for bright ones. The member adds a photo with the system
    photo picker, which needs no library permission. Without a photo, the
    sticker sits on the navy brand background, or on nothing (Clear) to
    paste over a photo in another app. Both round 2 layouts ship, corner
    first so the photo leads, then centered (owner, 2026-12-14).
  - Options: hide start and finish (on by default, trims the first and last
    0.1 mi or 150 m of the drawn route) and show heart rate (on by default).
    The line comes from the same route the activity's map shows
    (`ActivityRoute`, or the recorder's own points on the run summary),
    with no map tiles and no coordinates in the image.
  - Rendered on the iPhone (`ImageRenderer`) from the design tokens, at
    1080 × 1920 PNG with transparency for the sticker. No server change, no
    new stored data, no AI.
  - Save image and More… use the iOS share sheet, with the image plus the
    App Store link (replaced by the P2 link once it is live).
    `NSPhotoLibraryAddUsageDescription` is added, because saving to Photos
    from the share sheet needs it.
  - Attribution: an activity from the direct Garmin connection prints
    "Garmin [device]" on the image, as every Garmin view must. Share stays
    hidden on those activities until Garmin has had the mockups for 30
    days (see Notes). Activities from intervals.icu keep their existing
    attribution through `SourceAttributionLabel`. WHOOP workouts offer no
    Share while WHOOP data stays out of group views.
- [ ] **P1 — Straight to Instagram Stories, still or animated**
  - Share to Instagram Stories, the one orange action on the Share sheet,
    opens Instagram's story composer with the sticker (cut to its own size)
    as a movable sticker layer over the member's photo, or over the navy
    background as Instagram's background colors. A clear card goes as the
    sticker alone. It uses Instagram's `instagram-stories://share` URL
    scheme and pasteboard items, `instagram-stories` in
    `LSApplicationQueriesSchemes`, and the Meta app ID as
    `source_application` (`ios/TresFort/Share/InstagramStories.swift`).
  - Animate (owner, 2026-12-18: focus on Instagram Stories): the card as a
    6-second 1080 × 1920 H.264 video in which the route draws itself and
    the distance and time count up, then hold
    (`ShareStoryVideo.swift`). It goes to Instagram as the story's
    background video, and works without the app ID too: More… shares the
    video and Save video adds it to Photos. The preview plays it, still
    when Reduce Motion is on.
  - The link rides in the same pasteboard item as plain text, so pasting
    into Instagram's Link sticker gives the Tres Fort link, and one line
    on the Share sheet says so. Instagram doesn't let other apps add a
    tappable link to a Story. Check on the device that Instagram leaves
    the text on the pasteboard; if it doesn't, copy the link on return.
  - The button stays hidden while `InstagramStories.appID` is empty or
    Instagram isn't installed, and falls back to the share sheet when
    Instagram doesn't open. The code ships ahead of the app ID; setting it
    is a one-line change.
  - Reels and Facebook Stories take the same app ID and could reuse the
    video later; the owner chose Stories only for now.
- [ ] **P2 — A link that opens the app or the App Store**
  - A short `tresfort.app` path such as `/get` is a Universal Link, next to
    the `/join/*` paths in the AASA. It opens Tres Fort when the app is
    installed. Otherwise it shows a page with the App Store button and the
    brand card as its `og:image`, the way group invite links work. Android
    gets the matching `assetlinks.json` path once the Android app ships.
  - The link carries no run data and no member identity. An optional
    referral or "shared by" code is a separate decision (Notes).
  - Needs a website or Worker deploy, with the owner's written go-ahead.
- [ ] **P3 — Plan sticker and plan card (lifting days too)**
  - The plan sticker: the workout's name, "Done as planned" when every step
    hit its target, the reps against their target (from planned-run laps,
    `RunLaps`), distance and time, and the week as small fort towers (done,
    planned, rest) from the calendar projection. A lifting day shows the
    sets, volume, time and a new best, from the same sources as the workout
    summary.
  - The plan card: the same content on navy or paper for when there is no
    photo, tidied in round 2 to one headline, the reps chart, three numbers
    and the week.
  - The owner reviews the round 2 plan sticker and card before building.
- [ ] **P4 — Release and the owner's own Story**
  - TestFlight with the owner's go-ahead, then the owner shares a real run
    to his Story and checks the image, the link and the photo picker.
  - The App Privacy answers stay the same: nothing is collected, and the
    image goes only where the member sends it.

## Dependencies

| Local phase | Relationship | Target | Reason |
|---|---|---|---|
| P1 | gated_by | external:share-cards-meta-app-id | Instagram has shown "The app you shared from doesn't currently support sharing to Stories" for any app without a Meta (Facebook) app ID since January 2023. The owner creates a free Meta developer app and gives the ID. |
| P2 | gated_by | external:share-cards-link-deploy | The link page and AASA path go live only with the owner's written deploy go-ahead. |
| P3 | gated_by | external:share-cards-plan-design-review | The owner asked for the plan card to be tidied; build after he approves the round 2 version. |
| P0 | coordinates_with | plan:garmin | Garmin-direct activities need "Garmin [device]" on the image and Garmin's 30-day mockup notice before Share appears on them. |
| P0 | coordinates_with | plan:run-recorder | Share on the run summary after recording sits on the recorder's finish screen. |

## Next step

**Now (@agent):** Drive the P1 build (Instagram handoff and the animated
story) through CI and Codex. When the owner sends the Meta app ID, set
`InstagramStories.appID` in a one-line PR.

**Owner:** Create a Meta developer app, switch it to Live (it needs the
privacy policy URL, `tresfort.app/privacy`), and send its app ID. Try P0
and the animated story's Save video on a TestFlight build. Email Garmin
the share mockups if Garmin-direct runs should be shareable.

## Notes / open questions

- Instagram doesn't let other apps attach a link to a Story. Meta's sharing
  docs no longer mention the old `contentURL` attribution link, which only
  some partners ever had. The Link sticker that every Instagram account can
  use is the dependable way. The image always prints `tresfort.app` as well.
- Privacy: the route is optional on every style. The trim stops a home or
  work address from showing at the ends of the line, and no street map goes
  into the image. Heart rate can be hidden. Nothing is uploaded to Tres Fort
  to make a card.
- Garmin's license calls for "Garmin [device]" next to Garmin data in every
  view and export, and wants mockups of new UI that shows Garmin data 30 days
  before launch. Keep the confidential documents out of this repository.
- Round 1 also offered a poster card (the route as a shape with a big
  distance) and a map card (muted map with mile splits). They are not
  planned but can come back as extra styles.
- Open: a referral code in the link, so the owner can see which shares
  bring members. It would need its own privacy review.
- Android follows the [Android app](../android-app/plan.md); its share
  intent supports the same sticker and background layers.
