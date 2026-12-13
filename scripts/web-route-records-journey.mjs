import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

/** Synthetic three-lap recording, through the same TCX import as the recorder.
 * Distances and clocks stay physical: 180 samples/circuit on a 150 m circle. */
function circleRecording(startMs, secondsPerSample) {
  const iso = ms => new Date(ms).toISOString();
  const samples = 540;
  const radius = 150;
  const points = Array.from({ length: samples + 1 }, (_, i) => {
    const angle = i * Math.PI * 2 / 180;
    const lat = 37.77 + radius * Math.sin(angle) / 111195;
    const lon = -122.47 + radius * Math.cos(angle) / (111195 * Math.cos(37.77 * Math.PI / 180));
    return `<Trackpoint><Time>${iso(startMs + i * secondsPerSample * 1000)}</Time>`
      + `<Position><LatitudeDegrees>${lat.toFixed(7)}</LatitudeDegrees><LongitudeDegrees>${lon.toFixed(7)}</LongitudeDegrees></Position>`
      + `<AltitudeMeters>15</AltitudeMeters><DistanceMeters>${(i * Math.PI * 2 * radius / 180).toFixed(2)}</DistanceMeters>`
      + '<HeartRateBpm><Value>145</Value></HeartRateBpm></Trackpoint>';
  }).join('');
  return `<?xml version="1.0"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities>`
    + `<Activity Sport="Running"><Id>${iso(startMs)}</Id><Lap StartTime="${iso(startMs)}">`
    + `<TotalTimeSeconds>${samples * secondsPerSample}</TotalTimeSeconds><DistanceMeters>${Math.PI * 2 * radius * 3}</DistanceMeters>`
    + `<Calories>100</Calories><Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod><Track>${points}</Track>`
    + '</Lap></Activity></Activities></TrainingCenterDatabase>';
}

async function seed(apiCall) {
  const recordings = [];
  for (const [date, secondsPerSample, name] of [
    ['2026-12-10', 2, 'Synthetic park laps'], ['2026-12-09', 3, 'Synthetic easy laps'],
    ['2026-12-08', 4, 'Synthetic recovery laps'],
  ]) {
    const form = new FormData();
    const id = crypto.randomUUID();
    form.set('id', id); form.set('date', date); form.set('name', name);
    form.set('file', new Blob([circleRecording(Date.parse(`${date}T15:00:00Z`), secondsPerSample)],
      { type: 'application/xml' }), `${id}.tcx`);
    const result = await apiCall('POST', '/api/activities/recordings', form);
    assert(result.activity_id, 'The recorder import must keep a real activity.');
    recordings.push({ ...result, secondsPerSample });
  }
  const group = await apiCall('POST', '/api/groups', { name: 'Synthetic route group' });
  return { recordings, group, me: await apiCall('GET', '/api/me') };
}

// Keep the real search worker. Add four separate, repeated straight sections
// to each synthetic recording for the dense shortlist layout.
async function multipleSuggestions(page, origin, width) {
  const pattern = '**/api/activities/*/route-record-evidence';
  const balboa = [37776990, -122469361, 37776546, -122479106];
  // Fictional east/west efforts along four public DataSF street lines.
  let sections = [
    [37773257, -122469092, 37774031, -122460553],
    balboa,
    [37784573, -122469908, 37785539, -122460308],
    [37782702, -122469770, 37782122, -122482735],
  ];
  await page.route(pattern, async request => {
    const response = await request.fetch();
    const json = await response.json();
    const track = json.route;
    let lat = track.dlat.reduce((a, b) => a + b), lon = track.dlon.reduce((a, b) => a + b);
    for (const [y0, x0, y1, x1] of sections) {
      track.breaks.push(track.dt.length);
      for (let i = 0; i <= 180; i++) {
        const y = Math.round(y0 + (y1 - y0) * i / 180), x = Math.round(x0 + (x1 - x0) * i / 180);
        track.dt.push(i ? 2000 : 120000);
        track.dlat.push(y - lat);
        track.dlon.push(x - lon);
        track.alt.push(null);
        lat = y; lon = x;
      }
    }
    await request.fulfill({ response, json });
  });
  try {
    await page.goto(`${origin}/?route-records=shortlist#routes`);
    await page.getByRole('button', { name: 'Find segments' }).click();
    const cards = page.locator('.suggestion-list > li');
    await cards.nth(4).waitFor();
    const bounds = await cards.evaluateAll(items => items.map(li => li.getBoundingClientRect().toJSON()));
    assert.equal(bounds.length, 5);
    assert.equal(bounds.filter(box => box.top === bounds[0].top).length, width === 390 ? 1 : 3);
    assert.equal(await cards.locator('.suggestion-street').count(), 5);
    const titles = await cards.getByRole('heading').allTextContents();
    assert(titles.includes('Golden Gate Park loop') && titles.includes('Clement St') && titles.includes('Balboa St'), titles.join(', '));
    assert(!/bound stretch/i.test(await page.locator('.suggestion-list').innerText()));
    await screenshot(page, width, 'suggestion-grid');
    await page.emulateMedia({ colorScheme: 'dark' });
    await screenshot(page, width, 'suggestion-grid-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await cards.filter({ has: page.getByRole('heading', { name: 'Balboa St' }) })
      .getByRole('button', { name: 'Review segment' }).click();
    const name = page.getByLabel('Segment name', { exact: true });
    assert.equal(await name.inputValue(), 'Balboa St · Westbound');
    await page.getByRole('button', { name: 'Adjust segment' }).click();
    await page.getByRole('slider', { name: 'Start position' }).press('ArrowRight');
    await page.getByRole('button', { name: 'Choose finish' }).click();
    await page.getByRole('button', { name: 'Review segment' }).click();
    assert.equal(await name.inputValue(), '', 'A changed stretch must not inherit a stale street name.');

    // Repeat the search across regions. The street fixtures use public TIGER
    // lines in Portland and across the Oakland/Berkeley city boundary.
    await page.getByRole('link', { name: '← Routes' }).click();
    sections = [
      balboa,
      [45512078, -122643536, 45512064, -122631659], // SE Hawthorne Blvd
      [37848110, -122260883, 37857141, -122259612], // Telegraph Ave
      [47612000, -122340000, 47612000, -122330000], // Seattle, outside coverage
    ];
    await page.getByRole('button', { name: 'Find again' }).click();
    const uncovered = cards.filter({ has: page.getByText('Route outline', { exact: true }) });
    await uncovered.waitFor();
    assert.equal(await cards.count(), 5);
    assert.equal(await cards.locator('.suggestion-street').count(), 4);
    await screenshot(page, width, 'regional-suggestions');
    for (const [street, context, direction] of [
      ['SE Hawthorne Blvd', 'Portland', 'Eastbound'],
      ['Telegraph Ave', 'Oakland to Berkeley', 'Northbound'],
    ]) {
      const card = cards.filter({ has: page.getByRole('heading', { name: street, exact: true }) });
      const text = await card.innerText();
      assert(text.includes(`${context} · ${direction}`), text);
      assert.match(await card.locator('.suggestion-map-caption').innerText(), /Census/i);
      assert(await card.locator('.suggestion-street-name').count() > 0, `Missing street labels for ${street}`);
      await card.getByRole('button', { name: 'Review segment' }).click();
      assert.equal(await name.inputValue(), `${street} · ${direction}`);
      assert(await name.isEditable());
      await page.getByRole('link', { name: '← Routes' }).click();
    }
    assert.match(await uncovered.getByRole('heading').innerText(), /run · Part 5 · \d/);
    await uncovered.getByRole('button', { name: 'Review segment' }).click();
    assert.equal(await name.inputValue(), '', 'A route outside the map must not be given a guessed name.');
  } finally { await page.unroute(pattern); }
}

// These fictional rides sample public map lines, without contacting a provider.
// Convert packed 1e-5 degree positions to microdegree GPS deltas at about 5 m/s.
async function trailPoints(layer, originLat, name) {
  const bytes = await readFile(new URL(`../web/public/assets/${layer}-trails-v1.json.gz`, import.meta.url));
  const { names, lines } = JSON.parse(gunzipSync(bytes));
  const line = lines.filter(row => names[row[0]] === name).sort((a, b) => b.length - a.length)[0];
  assert(line, `Missing trail fixture: ${name}`);
  const points = [];
  for (let i = 2; i < line.length; i += 2) {
    const y = originLat * 1e6 + line[i] * 10, x = -124e6 + line[i + 1] * 10;
    if (!points.length) { points.push([y, x]); continue; }
    const [prevY, prevX] = points.at(-1);
    const meters = 0.111195 * Math.hypot(y - prevY, (x - prevX) * Math.cos(y * Math.PI / 180e6));
    const steps = Math.max(1, Math.round(meters / 5));
    for (let j = 1; j <= steps; j++) {
      points.push([prevY + Math.round((y - prevY) * j / steps), prevX + Math.round((x - prevX) * j / steps)]);
    }
  }
  return points;
}

function trailRecording(points, start_ms, offset) {
  return {
    v: 1, start_ms, breaks: [], dt: points.map((_, i) => i ? 1000 : 0), alt: points.map(() => null),
    dlat: points.map(([y], i) => i ? y - points[i - 1][0] : y + offset * 10),
    dlon: points.map(([, x], i) => i ? x - points[i - 1][1] : x),
  };
}

// Only swap the synthetic activity list and its private GPS evidence. The search
// worker, street and trail assets, suggestions and editor are the website's own.
async function trailSuggestions(page, origin, width, accountId) {
  const examples = [
    ['metro', 44, 'Quid Pro Flow Trail', 'Northwestbound'],
    ['usgs', 36, 'Marincello Trail', 'Eastbound'],
  ];
  const activities = [], evidence = new Map();
  for (const [layer, originLat, name] of examples) {
    const points = await trailPoints(layer, originLat, name);
    for (const offset of [-1, 0, 1]) {
      const id = crypto.randomUUID(), start = Date.UTC(2026, 11, 10 - activities.length, 15);
      activities.push({ id, user_id: accountId, name: 'Mountain bike ride', source: 'intervals',
        kind: 'ride', date: new Date(start).toISOString().slice(0, 10), canonical: 1, deleted_at: null, duplicate_of: null });
      evidence.set(id, { activity_id: id, sport: 'ride', source: 'intervals', timing: 'recorded',
        evidence_hash: `synthetic-${id}`, route: trailRecording(points, start, offset) });
    }
  }
  const state = '**/api/state', pattern = '**/api/activities/*/route-record-evidence';
  await page.route(state, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), external_activities: activities } });
  });
  await page.route(pattern, async route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    if (!evidence.has(id)) return route.continue();
    await route.fulfill({ json: evidence.get(id) });
  });
  try {
    await page.goto(`${origin}/?route-records=trails#routes`);
    await page.getByRole('button', { name: 'Find segments' }).click();
    await page.getByText('Checked 6 activities · 6 timed routes.').waitFor();
    const cards = page.locator('.suggestion-list > li');
    const credits = cards.getByRole('link', { name: /Metro trail data credits/ });
    assert.equal(await credits.getAttribute('href'), '/map-credits.html');
    await screenshot(page, width, 'trail-suggestions');
    const [tab] = await Promise.all([page.waitForEvent('popup'), credits.click()]);
    try { await tab.getByRole('heading', { name: 'Map credits', exact: true }).waitFor(); }
    finally { await tab.close(); }
    for (const [layer, , title, direction] of examples) {
      const card = cards.filter({ has: page.getByRole('heading', { name: title, exact: true }) });
      assert.match(await card.innerText(), /Trail section · 3 rides/);
      assert.equal(await card.locator('.suggestion-trail').getAttribute('stroke-dasharray'), '5 5');
      assert((await card.locator('.suggestion-map-caption').innerText()).toLowerCase().includes(layer));
      await card.getByRole('button', { name: 'Review segment' }).click();
      const name = page.getByLabel('Segment name', { exact: true });
      assert.equal(await name.inputValue(), `${title} · ${direction}`);
      assert(await name.isEditable());
      await page.getByRole('link', { name: '← Routes' }).click();
    }
  } finally {
    await page.unroute(pattern);
    await page.unroute(state);
  }
}

export async function routeRecordsJourney({ page, origin, apiCall, width, switchAccount, otherCourses }) {
  const fixture = await seed(apiCall);
  await trailSuggestions(page, origin, width, fixture.me.id);
  await multipleSuggestions(page, origin, width);
  await page.goto(`${origin}/#routes`);
  await page.getByRole('heading', { name: 'Routes', exact: true }).waitFor();
  const suggestions = page.getByRole('region', { name: 'Suggested segments' });
  await suggestions.getByRole('button', { name: 'Find segments' }).click();
  await suggestions.getByText(/Full loop · 3 runs/).waitFor();
  assert.match(await suggestions.innerText(), /6:00/);
  await screenshot(page, width, 'suggested-segments');
  const review = suggestions.getByRole('button', { name: 'Review segment' });
  const evidencePattern = '**/api/activities/*/route-record-evidence';
  await page.route(evidencePattern, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), evidence_hash: 'changed' } });
  });
  try {
    await review.click();
    await page.getByText(/recorded route changed/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Save segment' }).count(), 0);
  } finally { await page.unroute(evidencePattern); }
  await page.getByRole('link', { name: '← Routes' }).click();
  await review.click();
  await page.getByRole('button', { name: 'Save segment' }).waitFor();
  assert.equal(await page.getByLabel('Segment name', { exact: true }).inputValue(), 'Golden Gate Park loop · Counterclockwise');
  assert.equal((await apiCall('GET', '/api/route-records')).courses.length, 0, 'Finding and reviewing are read-only.');
  await page.getByRole('button', { name: 'Adjust segment' }).click();
  await page.getByRole('slider', { name: 'Start / finish position', exact: true }).waitFor();
  await page.getByLabel('Clockwise', { exact: true }).check();
  await page.getByRole('button', { name: 'Review segment' }).click();
  assert.match(await page.locator('.course-map-caption').innerText(), /Clockwise/);
  assert.equal(await page.getByLabel('Segment name', { exact: true }).inputValue(), 'Golden Gate Park loop · Clockwise');
  await page.getByLabel('Segment name', { exact: true }).fill('Custom loop');
  await page.getByRole('button', { name: 'Adjust segment' }).click();
  await page.getByLabel('Counterclockwise', { exact: true }).check();
  await page.getByRole('button', { name: 'Review segment' }).click();
  assert.equal(await page.getByLabel('Segment name', { exact: true }).inputValue(), 'Custom loop');
  await page.getByRole('link', { name: '← Routes' }).click();
  await page.getByRole('combobox', { name: /^Source activity/ }).selectOption(fixture.recordings[0].activity_id);
  await page.getByRole('button', { name: 'Choose segment', exact: true }).click();
  await page.getByRole('heading', { name: 'New segment', exact: true }).waitFor();
  await page.getByLabel('Full loop', { exact: true }).check();
  const line = page.getByRole('slider', { name: 'Start / finish position', exact: true });
  const setRange = async (locator, value) => {
    await locator.evaluate((input, next) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(next));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  };
  const distanceBefore = (await page.locator('.course-map-caption').innerText()).split(' · ')[0];
  await setRange(line, 50);
  assert.equal((await page.locator('.course-map-caption').innerText()).split(' · ')[0], distanceBefore);
  await setRange(line, 236);
  assert.equal((await page.locator('.course-map-caption').innerText()).split(' · ')[0], distanceBefore,
    'Moving the shared start/finish line preserves one circuit.');
  assert(Number(await line.getAttribute('max')) < 1000, 'Three recorded laps reduce to one course circuit.');
  await page.getByLabel('Clockwise', { exact: true }).check();
  assert.match(await page.locator('.course-map-caption').innerText(), /Clockwise/);
  await page.getByLabel('Counterclockwise', { exact: true }).check();
  await page.getByText('Map unavailable. The recorded route shape is shown below; use the position controls to choose your line.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('img', { name: 'Recorded route shape, without a basemap' }).count(), 1,
    'Missing local map credentials produce an honest, usable fallback.');
  await screenshot(page, width, 'loop-creation');
  await page.getByRole('button', { name: 'Review segment', exact: true }).click();
  await page.getByLabel('Segment name', { exact: true }).fill('Park circuit');
  const saves = [];
  const savePattern = '**/api/route-records';
  await page.route(savePattern, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    saves.push(route.request().postDataJSON());
    const response = await route.fetch();
    if (saves.length === 1) {
      assert(response.ok(), await response.text());
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"synthetic_lost_ack"}' });
    } else await route.fulfill({ response });
  });
  try {
    await page.getByRole('button', { name: 'Save segment', exact: true }).click();
    await page.getByRole('button', { name: 'Retry saving segment', exact: true }).waitFor();
    assert(await page.getByLabel('Segment name', { exact: true }).isDisabled());
    await page.getByRole('button', { name: 'Retry saving segment', exact: true }).click();
    await page.getByRole('heading', { name: 'Park circuit', exact: true }).waitFor();
    assert.deepEqual(saves[1], saves[0], 'An ambiguous save retries the identical receipt and geometry selection.');
  } finally { await page.unroute(savePattern); }
  const { courses } = await apiCall('GET', '/api/route-records');
  assert.equal(courses.length, 1, 'A committed save with a lost response creates one course.');
  const courseId = courses[0].id;
  await page.getByRole('button', { name: 'Check activities', exact: true }).click();
  await page.getByText(/Available history checked\./).waitFor();
  // The scan message precedes reloading the matched attempts into the page.
  await page.getByRole('button', { name: 'Check activities', exact: true }).click({ trial: true });
  let detail = await apiCall('GET', `/api/route-records/${courseId}`);
  assert.equal(detail.coverage, 'available_history');
  assert(detail.checked_at);
  assert(detail.best && Math.abs(detail.best.elapsed_ms - 360000) < 1000, JSON.stringify(detail));
  assert.equal(detail.attempts.length, 6, 'Two complete crossings in each three-lap recording; partial ends do not count.');
  assert.match(await page.getByRole('region', { name: 'Your best recorded time', exact: true }).innerText(), /6:00/);

  await page.getByRole('combobox', { name: /^Group/ }).selectOption(fixture.group.id);
  await page.getByRole('button', { name: 'Share segment with group', exact: true }).click();
  await page.getByRole('button', { name: 'Share my times with this group', exact: true }).waitFor();
  const leaderboard = () => apiCall('GET', `/api/route-records/${courseId}/leaderboard?group_id=${fixture.group.id}`);
  assert.equal((await leaderboard()).entries.length, 0, 'Publication alone shares no times.');
  assert.equal(await page.getByLabel('Include my previous activities', { exact: true }).isChecked(), false);
  await page.getByRole('button', { name: 'Share my times with this group', exact: true }).click();
  await page.getByRole('button', { name: 'Stop sharing my times', exact: true }).waitFor();
  assert.equal((await leaderboard()).entries.length, 0, 'New participation does not include earlier activities by default.');
  await page.getByLabel('Include my previous activities', { exact: true }).check();
  await page.getByRole('button', { name: 'Update history sharing', exact: true }).click();
  await page.getByRole('table', { name: 'Best recorded time per participating member', exact: true }).waitFor();
  let board = await leaderboard();
  assert.equal(board.entries.length, 1);
  assert.equal(board.entries[0].user_id, fixture.me.id);
  assert.equal(board.entries[0].rank, 1);
  assert(!('activity_id' in board.entries[0]) && !('route' in board.entries[0]), 'The group result contains no private trace link.');

  // Simulate a bounded history page that does not contain the independently
  // selected best. Reads alone are shaped; exclusion/undo still use real D1.
  // The service fixture covers the actual 101-faster-excluded-row boundary.
  const detailPattern = `**/api/route-records/${courseId}`;
  await page.route(detailPattern, async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const found = await response.json();
    await route.fulfill({ response, json: { ...found,
      attempts: found.attempts.filter(a => a.id !== found.best?.id), attempts_truncated: true } });
  });
  try {
    const offPageBest = (await apiCall('GET', `/api/route-records/${courseId}`)).best;
    await page.reload();
    await page.getByRole('heading', { name: 'Park circuit', exact: true }).waitFor();
    assert.equal(await page.getByRole('region', { name: 'Your attempts', exact: true }).getByRole('button', { name: 'Exclude attempt', exact: true }).count(), 5);
    await page.getByRole('button', { name: 'Exclude this best time', exact: true }).click();
    await page.getByText(/^Excluded .* recorded /).waitFor();
    assert.equal((await apiCall('GET', `/api/route-records/${courseId}`)).attempts.find(a => a.id === offPageBest.id).excluded, true);
    await page.getByRole('button', { name: 'Undo best time exclusion', exact: true }).click();
    await page.getByRole('button', { name: 'Undo best time exclusion', exact: true }).waitFor({ state: 'hidden' });
    assert.equal((await apiCall('GET', `/api/route-records/${courseId}`)).attempts.find(a => a.id === offPageBest.id).excluded, false);
    // Undo updates its receipt before the follow-up detail read completes.
    // Wait for the UI to finish that read before removing its read interceptor.
    await page.getByRole('button', { name: 'Exclude this best time', exact: true }).click({ trial: true });
  } finally { await page.unroute(detailPattern); }
  await page.reload();
  await page.getByRole('heading', { name: 'Park circuit', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Exclude attempt', exact: true }).first().click();
  await page.getByRole('button', { name: 'Include attempt', exact: true }).waitFor();
  detail = await apiCall('GET', `/api/route-records/${courseId}`);
  assert.equal(detail.attempts.filter(a => a.excluded).length, 1);
  await page.getByRole('button', { name: 'Include attempt', exact: true }).click();
  await page.getByRole('button', { name: 'Exclude attempt', exact: true }).nth(5).waitFor();
  await screenshot(page, width, 'saved-records');
  if (width === 1280) {
    await page.emulateMedia({ colorScheme: 'dark' });
    await screenshot(page, width, 'saved-records-dark');
    await page.emulateMedia({ colorScheme: 'light' });
  }
  await page.reload();
  await page.getByRole('heading', { name: 'Park circuit', exact: true }).waitFor();
  assert.match(await page.getByRole('region', { name: 'Your best recorded time', exact: true }).innerText(), /6:00/);
  await page.getByRole('button', { name: 'Stop sharing my times', exact: true }).click();
  await page.getByRole('button', { name: 'Share my times with this group', exact: true }).waitFor();
  assert.equal((await leaderboard()).entries.length, 0, 'Withdrawal removes the member from the board.');

  // The separate section flow and the server account fence are exercised with
  // a reviewed draft kept open while another tab changes the session cookie.
  await page.goto(`${origin}/#routes/new/${fixture.recordings[1].activity_id}`);
  await page.getByRole('slider', { name: 'Start position', exact: true }).waitFor();
  await setRange(page.getByRole('slider', { name: 'Start position', exact: true }), 100);
  await page.getByRole('button', { name: 'Choose finish', exact: true }).click();
  await setRange(page.getByRole('slider', { name: 'Finish position', exact: true }), 400);
  await page.getByRole('button', { name: 'Review segment', exact: true }).click();
  await page.getByLabel('Segment name', { exact: true }).fill('Private draft section');
  const beforeOther = await otherCourses();
  await switchAccount('other');
  await page.getByRole('button', { name: 'Save segment', exact: true }).click();
  await page.getByRole('heading', { name: 'Your account changed in another tab', exact: true }).waitFor();
  assert.deepEqual(await otherCourses(), beforeOther, 'A stale creator cannot save in another account.');
  assert.equal((await apiCall('GET', '/api/route-records')).courses.length, 1);
  await switchAccount('original');
  await page.goto(`${origin}/?route-records=section#routes/new/${fixture.recordings[0].activity_id}`);
  await page.getByRole('slider', { name: 'Start position', exact: true }).waitFor();
  await setRange(page.getByRole('slider', { name: 'Start position', exact: true }), 100);
  await page.getByRole('button', { name: 'Choose finish', exact: true }).click();
  await setRange(page.getByRole('slider', { name: 'Finish position', exact: true }), 400);
  await screenshot(page, width, 'section-creation');
  await page.getByRole('button', { name: 'Review segment', exact: true }).click();
  await page.getByLabel('Segment name', { exact: true }).fill('Park stretch');
  await page.getByRole('button', { name: 'Save segment', exact: true }).click();
  await page.getByRole('heading', { name: 'Park stretch', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Check activities', exact: true }).click();
  await page.getByText(/Available history checked\./).waitFor();
  const section = (await apiCall('GET', '/api/route-records')).courses.find(c => c.name === 'Park stretch');
  assert(section && section.kind === 'section' && Math.abs(section.distance_m - 300) < 1);
  const sectionDetail = await apiCall('GET', `/api/route-records/${section.id}`);
  assert(sectionDetail.best && Math.abs(sectionDetail.best.elapsed_ms - 114600) < 1000);
  await page.getByRole('button', { name: 'Delete segment…', exact: true }).click();
  await page.getByRole('button', { name: 'Keep segment', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Delete segment', exact: true }).click();
  await page.getByRole('heading', { name: 'Routes', exact: true }).waitFor();
  assert.equal((await apiCall('GET', '/api/route-records')).courses.length, 1);
}

async function screenshot(page, width, name) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false,
    `Route records must fit the ${width}px viewport.`);
  const folder = process.env.WEB_ROUTE_RECORDS_EVIDENCE_DIR;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await page.screenshot({ path: path.join(folder, `${name}-${width}.png`), fullPage: true });
}
