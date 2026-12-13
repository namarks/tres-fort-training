# Tres Fort on the web

The web app at `app.tresfort.app`: a
React single-page app in `src/`, served by the `tres-fort-web` Worker, whose
same-origin gateway (`worker/gateway.ts`) finishes Sign in with Apple, keeps
the app JWT in an `HttpOnly` cookie and forwards `/api/*` to the API Worker.
Reads pass for any API path except the iPad Station link key; writes pass only
for the plan edits and Settings changes listed in `WRITE_ROUTES` (connection
sync and disconnect, Apple Health group sharing, removing AI apps' access),
plus allowing or denying an AI app's connection request on `/coach/authorize`
(`CoachApprovalPage.tsx`). Sign in with Apple returns to that page when it
started there. `POST /connect/{intervals,whoop}/{start,finish}` starts and
finishes a provider connection through the API's `/auth/...` routes; the
provider returns to `#settings/connections` with a completion secret in the
fragment that only this web session can use (`src/connections.ts`).
A new account opening the site gets the first-run setup (`SetupFlow.tsx`).

## Checks

```bash
npm ci
npm run check        # typecheck, tests and build
```

The repository's `npm test` runs the same check once.

From the repository root, `npm run test:web-onboarding` runs the mixed-week
onboarding journey at 1280 and 800 pixels (including keyboard actions). It
uses local Chrome, or `CHROME_BIN`, with the actual web gateway, API Worker
and a disposable migrated D1. Synthetic members create a run and timed core,
save separate weekday times, recover lost acknowledgements, failed reads,
schedule failures and version conflicts, then refresh and reach the iPhone
handoff. Separate journeys check account switching in another tab and a
rejected creation followed by a failed refresh. `setup` and `setup-mobile`
walk the first-run setup and Settings. No provider credentials are
needed. Run after `npm test` has finished its web dependency installation.
The script removes its local
Workers and temporary database when it exits.

## Running it locally

Run the API Worker and this Worker side by side; the service binding finds the
API through Wrangler's local registry.

```bash
# Repository root, with APP_JWT_SECRET and DEV_AUTH_SECRET in .dev.vars
npx wrangler d1 migrations apply tres-fort-db --local
npx wrangler dev --port 8787

# web/, with DEV_AUTH_SECRET (the same value) and
# WEB_ORIGIN=http://localhost:8788 in web/.dev.vars
npm run build
npx wrangler dev --config wrangler.jsonc --port 8788 --local-upstream localhost:8788
```

`--local-upstream` keeps the request's own origin; without it Wrangler uses the
custom domain from `wrangler.jsonc`, and the gateway refuses the page's writes.
Sign in by posting to `/auth/dev` from the page (for example
`fetch('/auth/dev', { method: 'POST' })` in the browser console), which is
only routed when `DEV_AUTH_SECRET` is set. Rebuild after changing `src/`.

## Maps under recorded routes

A run recorded in the iPhone app shows its route under the run in the day
panel, on Apple Maps (MapKit JS), as in the app. The page asks the gateway for
the site's MapKit JS token at `/maps/token` (signed-in pages of this site
only) and loads MapKit JS from Apple for activity maps and segment review.
Without a token, or when MapKit can't load or refuses the token, it draws the
route's shape without a map.

Make the token once in the Apple Developer account: Certificates, Identifiers
& Profiles → Services → Maps → Configure → Tokens → (+), Token Type
**MapKit JS**, Restriction Type **Domain**, validity **No Expiration**,
Websites `app.tresfort.app`. Then, at deploy time:

```bash
npx wrangler secret put MAPKIT_TOKEN --config wrangler.jsonc
```

For local development, a token whose websites include `localhost` can go in
`web/.dev.vars` as `MAPKIT_TOKEN`. The content security policy in
`public/_headers` allows Apple's map hosts (`*.apple-mapkit.com`),
WebAssembly and inline styles, which MapKit JS adds to the page.

### Suggested segments

After an explicit search, the browser worker loads fixed public files from
the website for the regions near the suggestions. The website can infer the
requested counties. URLs contain no activity or coordinate parameters and
requests omit cookies. No route points go to a geocoder or tile service for
these cards. Street and trail names require aligned nearby paths at six or
more of nine samples. Ambiguous matches fall back to local context or the
source activity and distance. Map failures leave ordinary suggestions
reviewable as outlines. Draft names remain editable.

The 2026-12-12 snapshot covers all nine Bay Area counties, plus Clackamas,
Multnomah and Washington in Oregon. San Francisco retains active street and
park centerlines and neighborhood labels from [DataSF](https://data.sf.gov/d/3psu-pn9h).
The other counties use [2025 TIGER/Line](https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.2025.html)
roads split at city and census-designated place boundaries.

Dashed paths use [USGS](https://www.usgs.gov/national-digital-trails/data)
land trails marked for bicycles in the Bay Area and
[Metro](https://www.arcgis.com/home/item.html?id=ebf84e990309466fa2b3d7262dda07cc)
open or fee-access trails tagged for mountain biking in the Portland area.
These inventories have gaps and cannot confirm current access or surface.
Keep the Metro credit link and [attribution](public/map-credits.html) with
the assets. Mountain biking uses existing timed ride evidence. A repeated
ride section from 300 m up to the normal 750 m minimum can fill a spare
card only if it matches a named trail. The three-activity minimum, direction
checks, saved segment suppression and timing rules still apply.

To refresh the regional layers from the repository root, use an empty
temporary folder. The script downloads only public data. Omit `--download`
to rebuild from the same files. Inspect coverage changes and source terms,
update the snapshot date and run the web tests before committing.

```sh
(
  inputs=$(mktemp -d) || exit 1
  trap 'rm -r "$inputs"' EXIT
  uv run scripts/build-regional-streets.py "$inputs" --download
)
```

Refresh the San Francisco neighborhood layer independently.

```sh
streets=$(mktemp)
curl -fsSL --compressed 'https://data.sf.gov/resource/3psu-pn9h.json?$select=streetname_gc,nhood,layer,line&$where=active=true&$order=cnn&$limit=50000' -o "$streets"
node scripts/build-segment-streets.mjs "$streets"
rm "$streets"
```

## Deploying

Deploying `tres-fort-web`, and the API Worker it depends on, needs the owner's
written go-ahead each time. Deploy the API Worker first when both change.
