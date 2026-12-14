# Establish Tres Fort Training as the public development repository

Slug: public-repository · Status: done · Archived: completed · Updated: 2026-12-14 · Theme: release

## Goal

Make `namarks/tres-fort-training` the single active development repository,
using a reviewed current-source snapshot with fresh Git history. Keep the
original repository private as historical evidence and archive it only after
the transition is verified and the owner authorizes archival. Nicholas Marks
controls official releases under the root source license and contributor terms.
Public code does not grant access to production or private support data.

The owner approved publication with the Garmin integration retained after the
bounded content review. That decision records publication authority, not a new
provider permission or a finding that every contractual uncertainty is resolved.
Detailed review evidence stays private. Production changes and app distribution
remain separate decisions.

## Phases

- [x] **P0 — Establish private staging**
  - Export original main without Git history; preserve historical planning,
    release records, tester imports and audit evidence in the private original.
  - Create the new repository with owner-only write access and no self-hosted
    runners or production secrets.
- [x] **P1 — Review the publication candidate**
  - [x] **(a) Prepare and locally verify the candidate**
  - Sanitize private contact/account literals; retain runtime code, migrations
    and synthetic tests. Use neutral symbols without separately licensed artwork;
    the standard release upload requires complete private artwork.
  - Prepare source/contributor terms, notices, setup, hosted-only CI and the
    owner-attested contributor-rights check. Local checks and independent review
    passed; preserve the exact source/candidate comparison privately.
  - [x] **(b) Review provenance and record the owner decision**
  - The bounded provider review found no live credentials or identifiable user
    records in its Garmin slice and matched much of the connection flow to
    official public documentation. Remaining protocol-provenance uncertainty was
    disclosed privately. The owner explicitly chose publication with Garmin retained.
- [x] **P2 — Publish and qualify hosted verification**
  - [x] **(a) Publish and establish repository controls**
  - Published `main` at `659c045e03512b46c6534df8cf8b2ead276d5549` on
    2026-11-15. Original source main was `bded5f82d0b96e30fec979cca902e20ac9c14ea6`.
  - Protected main requires plan graph, typecheck + tests, iOS build + tests and
    contributor rights from GitHub Actions, with current-main freshness and
    administrator enforcement. Conversation resolution is required; force pushes
    and branch deletion are disabled.
  - Verified private vulnerability reporting, secret scanning, push protection,
    dependency alerts, approval for all outside-contributor workflow runs,
    read-only default tokens, enforced action SHA pinning and an exact four-action
    allowlist. Only the owner has write access; no self-hosted runners or secrets.
  - [x] **(b) Verify the published candidate on hosted CI**
  - Hosted CI fixes landed in [PR #1](https://github.com/namarks/tres-fort-training/pull/1):
    authenticated XcodeGen downloads and full-job limits raised from 40 to 90 minutes, retaining
    the 30-minute smoke limit. Its [full CI run](https://github.com/namarks/tres-fort-training/actions/runs/43755367763)
    passed all nine iOS jobs and backend checks on `90d66ece`; three UI cases
    passed on their configured retries. It merged as `825487fc`, whose tree
    exactly matches the reviewed and tested head.
  - The duplicate [post-merge full run](https://github.com/namarks/tres-fort-training/actions/runs/43767779475)
    was stopped to prioritize the targeted policy follow-up. Full release
    qualification of published main remains pending: require every UI, Station
    and App Store simulator job on the exact release commit through nightly or
    manual CI. Publication or a passing smoke job does not authorize release.
  - Qualify the narrower CI policy with affected deterministic checks and one
    iPhone build/unit-test job. Workflow setup, selector and contract-test edits
    use that path; native verifier, device-list and packaging changes retain
    full verification. Changes to native workflow execution require a manual full run.
  - Hosted iOS jobs restore main's last build from a GitHub cache, so a PR
    recompiles only what it changed. Only main saves builds; PRs, forks included,
    only restore, and the nightly release check still builds from scratch. See
    `docs/IOS-VERIFICATION.md`. No self-hosted runners.
  - The narrower policy merged in [PR #5](https://github.com/namarks/tres-fort-training/pull/5)
    and the build cache in [PR #3](https://github.com/namarks/tres-fort-training/pull/3).
    Published main then passed the full release check on hosted CI: the
    nightly run on `4a72998` (2026-11-16) and a manual run on `6b56a3a`
    (2026-11-17, [run 43989778966](https://github.com/namarks/tres-fort-training/actions/runs/43989778966)),
    every UI, Station and App Store simulator job included. TestFlight 1.2
    (83) was built from that commit.
- [x] **P3 — Complete the development transition**
  - Verify clean-clone backend and simulator onboarding and an ordinary fork PR.
  - Verify owner release automation, licensed artwork supply and private feedback
    destinations independently. No production credentials belong in public CI.
  - Move active development after verification. Archive the original only with
    owner authorization and after confirming no active automation needs writes.
  - Done so far: all development moved here on 2026-11-15, and the owner
    archived the original repository (read-only) on 2026-11-16. Owner
    release automation works from this repository: the 2026-11-17 API and
    web releases and TestFlight 1.2 (83) were built from public main, and
    TestFlight feedback still reads with `npm run beta:feedback:list`.
    Contributor docs and the feature idea form landed in
    [PR #6](https://github.com/namarks/tres-fort-training/pull/6).
  - Left: the first ordinary fork PR from an outside contributor (terms
    comment, the owner's "Approve and run", Codex on request), and a check
    that an official build was uploaded with the licensed artwork supplied
    through the ignored paths in `docs/RELEASE-ASSETS.md`.
  - Closed by the owner in the December plan audit (2026-12-14): TestFlight
    builds 84 to 89 were uploaded from this repository with the licensed
    artwork copied into the ignored paths, and the fork path is in place
    (contributor terms comment, the `workflow_run` rights check from
    [PR #58](https://github.com/namarks/tres-fort-training/pull/58), the
    owner's "Approve and run"). The first outside fork PR is no longer a
    plan gate; if it reveals a problem, that is an ordinary fix. The artwork
    step stays in `docs/RELEASE-ASSETS.md` for every official build.

## Next step

**Archived (2026-12-14):** this repository is the single development
repository and the original is archived. Nothing further is planned here.

## Notes / open questions

- The original repository is private and was archived (read-only) by the owner
  on 2026-11-16. No further old history rewrite or deletion is needed for this
  clean-snapshot route.
- Contributor terms 1.1 (2026-11-15, owner's choice): outside contributors
  accept once with a pull-request comment; branches in this repository pass as
  the owner's own work; the owner can still approve or revoke one PR head by
  hand. The check records acceptance, not legal verification of authority.
- Contributors use forks. Keep repository write access owner-only: an Actions
  source-pinned status does not distinguish privileged workflows created by
  another same-repository writer.
- Raw provider logos stay outside public Git history. Official releases supply
  licensed artwork through ignored paths in `docs/RELEASE-ASSETS.md`.
- GitHub blocks `pull_request_target` in public repositories by default since
  2026-12-02, so the contributor rights check stopped reporting on new PR
  heads (each run was a startup failure). It now re-checks when a PR's `CI`
  run is requested (`workflow_run`), still running only main's copy of the
  workflow. No Actions event policy for `pull_request_target` is needed.
- The protection API accepts `required_status_checks.checks` or legacy `contexts`
  for input, not both together. The committed payload uses app-bound `checks`.
- Optional automatic dependency-update PRs and extended secret-scanning settings
  remain disabled; the enabled vulnerability alerts and secret protections are
  distinct controls.
