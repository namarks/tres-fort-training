import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const button = (page, name) => page.getByRole('button', { name, exact: true });
async function capture(page, name) {
  const dir = process.env.WEB_ONBOARDING_ARTIFACTS;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: path.join(dir, name + '-1520.png'), fullPage: true });
}

export async function buddiesJourney({ page, buddy, origin, apiCall, asBuddy }) {
  buddy.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 1520, height: 960 });
  for (const tab of [page, buddy]) await tab.emulateMedia({ colorScheme: 'dark' });
  const group = await apiCall('POST', '/api/groups', { name: 'Tuesday training' });
  const { code } = await apiCall('POST', '/api/groups/' + group.id + '/invites', {});
  await asBuddy('POST', '/api/groups/join', { code });
  const { plan } = await apiCall('PUT', '/api/plan/active', { name: 'Winter training' });
  const workout = await apiCall('POST', '/api/workouts', { name: 'Morning strength', exercise_ids: ['ex_bench'],
    expected_plan_id: plan.id, expected_version: plan.version });
  const latest = await apiCall('GET', '/api/state');
  const week = Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(day => [day, workout.id]));
  await apiCall('PUT', '/api/plan/schedule', { week, extras: {}, times: {},
    expected_plan_id: plan.id, expected_version: latest.plan.version });
  const before = await apiCall('GET', '/api/state');
  await page.goto(origin + '/#plan');
  const nav = page.getByRole('navigation', { name: 'Training' });
  await nav.waitFor();
  assert.deepEqual(await nav.getByRole('link').allTextContents(), ['Plan', 'Activity', 'Progress']);
  await page.getByRole('link', { name: 'Ask a buddy', exact: true }).click();
  await page.waitForURL('**/#buddies/ask');
  await button(page, /^Choose /).click();
  await page.getByLabel('Include workout names').uncheck();
  await capture(page, 'buddies-invite');
  await button(page, 'Send request').click();
  await button(page, 'Cancel request').waitFor();
  await buddy.goto(origin + '/#buddies');
  await button(buddy, 'Accept').click();
  await button(buddy, 'You got this').waitFor();
  const shared = await asBuddy('GET', '/api/buddies');
  assert.equal(shared.pairs[0].role, 'buddy');
  assert.equal(shared.pairs[0].calendar.today.status, 'planned');
  assert(!JSON.stringify(shared).includes('Morning strength'));
  await page.goto(origin + '/#plan');
  await button(page, /^Ask .+ for a push$/).click();
  await page.getByText(/^You asked .+ for a push/).waitFor();
  await buddy.reload();
  await buddy.getByRole('heading', { name: /asked for a push/ }).waitFor();
  await capture(buddy, 'buddies');
  // The Worker commits the first send, then the response disappears.
  let sendId;
  await buddy.route('**/api/buddies', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON();
    if (body.action !== 'nudge') return route.continue();
    if (sendId) {
      assert.equal(body.id, sendId);
      return route.continue();
    }
    sendId = body.id;
    const committed = await route.fetch();
    assert.equal(committed.status(), 200);
    return route.fulfill({ status: 503, json: { error: 'lost_response' } });
  });
  await button(buddy, 'You got this').click();
  await button(buddy, 'Retry same action').click();
  await buddy.getByText(/1 of 3 pushes sent today/).waitFor();
  await page.reload();
  await button(page, 'On it').waitFor();
  await capture(page, 'buddies-plan');
  await button(page, 'On it').click();
  await page.getByText(/You replied/).waitFor();
  assert.equal((await apiCall('GET', '/api/buddies')).updates.filter(e => e.kind === 'nudge').length, 1);
  await buddy.reload();
  await buddy.getByText(/replied “On it”/).first().waitFor();
  await page.locator('header').getByRole('link', { name: 'Buddies', exact: true }).click();
  await button(page, 'Sharing').click();
  await page.getByLabel('Include the workout name').check();
  await button(page, 'Save sharing').click();
  await button(page, 'Save sharing').waitFor({ state: 'hidden' });
  await buddy.reload();
  await buddy.getByText(/Morning strength planned today/).waitFor();
  await button(buddy, 'End pairing').click();
  await button(buddy, 'Confirm end').click();
  await button(buddy, 'Confirm end').waitFor({ state: 'hidden' });
  assert.deepEqual((await apiCall('GET', '/api/buddies')).pairs, []);
  assert.equal((await apiCall('GET', '/api/state')).plan.version, before.plan.version);
}
