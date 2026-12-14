# Route and segment records

Slug: route-records · Status: gated · Updated: 2026-12-14 · Theme: connected-training

## Goal

On the website, a member can define a directed section or a full loop from an
activity map, save it, and compare elapsed times from their available activity
history. A course can be shared with a private group; each member separately
chooses whether to contribute records and whether to include earlier attempts.

## Phases

- [x] **P0 — Agreed map interaction and website-first scope**
  The reviewed prototype uses Start → Finish → Review for a section and one
  combined start/finish marker for a full loop, with a direction choice. Moving
  a loop's line preserves its full-circuit distance. The owner activated website
  implementation on 2026-12-12. Native clients are a later decision.
- [x] **P1 — Website creation, matching and private group records**
  Persist immutable course geometry; distinguish recorded timestamps from
  display-only timing; match full directed paths and keep elapsed pauses.
  Check the requesting member's available history in bounded batches. Show
  coverage and let the member exclude a bad attempt. Share course geometry
  independently from consent to contribute records. Current membership, blocks,
  source-sharing restrictions, deletion and account changes govern visibility.
  Verify the real gateway, Worker and disposable D1 through a browser journey,
  with focused geometry, authorization, lifecycle and web checks.
  Implemented in `codex/web-route-records`. Verification: 16 geometry fixtures,
  18 real-D1 route-record tests, account lifecycle regressions, 489 web tests,
  TypeScript and desktop/390px browser journeys against the real gateway,
  Worker and disposable D1. Independent local review found no remaining P1/P2
  blockers after fixes for source-update races, noisy-loop snapping, section
  selection and ordered attempt corrections. The best time can be excluded and
  restored even when it falls outside the history page; an acknowledged Undo
  fences a delayed earlier exclusion. Apple MapKit event contracts are covered
  with SDK stubs; the browser
  journeys use the explicit shape fallback because no local MapKit token is set.
- [x] **P2 — Repository review and integration**
  Complete local independent review and configured checks on the final head,
  obtain the required Codex review and hosted checks, and leave the PR for the
  owner to merge. Record the integrated commit after it is actually merged.
  Local `npm test` passed all three real-D1 shards (1,904 tests), the 489 web
  tests/build, and the website/shell prerequisites. TypeScript, plan validation,
  independent local review and the final desktop/mobile browser journeys passed.
  The owner merged [PR #59](https://github.com/namarks/tres-fort-training/pull/59)
  at `39ed069f264804a61fd9020e9354470ddb2c1207` after review and checks.
- [ ] **P3 — Authorized release and live acceptance**
  The owner authorized the initial release on 2026-12-12. Migration 0081,
  the Worker and website shipped. A real recorded run reached Review on
  Apple Maps using taps and sliders. Marker drag completion and a live
  consenting group remain unverified. Group behavior has synthetic coverage.
- [x] **P4 — Private suggestions on the website**
  An explicit search compares up to 60 recent runs and rides in the browser.
  Suggest up to five directed stretches or loops with timed matches in at
  least three distinct same-sport activities. Show coverage and preview times.
  Recheck the source fingerprint before opening the editable draft. Saving
  and sharing remain separate choices. Synthetic tests exercise repeated
  laps, overlapping paths, account changes, cancellation and stale evidence.
- [x] **P5 — Review, integrate and release suggestions**
  The owner merged [PR #61](https://github.com/namarks/tres-fort-training/pull/61)
  at `55b04075c79910fb1d6828de5928d67ef267c117`. The authorized website
  release shipped on 2026-12-12.
- [x] **P6 — Street previews and place names**
  Show nearby streets, start and finish, and direction in Suggested segments.
  Use a local San Francisco street layer for editable street or neighborhood
  names. Keep an activity and distance reference when coverage is missing or
  ambiguous. Verify desktop and phone layouts, source revalidation and name
  edits. The owner merged [PR #63](https://github.com/namarks/tres-fort-training/pull/63)
  at `0062f4284956340cd88110718cf8e7f407721d8d`. The authorized website
  deployment was verified on 2026-12-12.
- [ ] **P7 — Regional streets and bike trails**
  Show streets and editable names across the nine Bay Area counties and
  greater Portland, Oregon. Include bike trails with distinct lines and
  match repeated mountain bike rides using the existing timing rules.
  Test regional boundaries, nearby parallel paths, short named trails and
  incomplete coverage. Keep all map matching in the browser. The website
  may receive requests for fixed county files. No GPS goes to map providers
  for these suggestions.

## Dependencies

| Local phase | Relationship | Target | Reason |
|---|---|---|---|
| P3 | gated_by | external:route-records-live-group | Live sharing and contribution need consenting members. |
| P7 | gated_by | external:route-suggestions-integration | Merged in PR #66; the website release needs separate authorization. |

## Next step

**Now (@owner):** P7 merged in
[PR #66](https://github.com/namarks/tres-fort-training/pull/66) on
2026-12-13. Release the website with a written go-ahead (check
`wrangler deployments list` first in case it already shipped), then look
at a Bay Area or Portland suggestion with streets and bike trails; P7
closes on that. P3 live group acceptance remains independent and needs a
second consenting member.

## Notes / open questions

- “Best” means the eligible attempts actually checked in available imported
  history. The normal provider sync does not establish lifetime completeness.
- Course geometry is immutable once saved. A new direction or changed path
  creates a new course so existing comparisons retain their meaning.
- A map with missing or synthetic timestamps can supply geometry but cannot
  establish a record. GPS gaps, shortcuts and uncertain matches stay unranked.
- Group views reveal the shared course and opted-in best times, never another
  member's complete activity trace. Direct Garmin and WHOOP evidence is excluded.
- A source fingerprint detects a change when evidence is fetched; it is not a
  guarantee that an upstream provider has not changed since the last check.
