import assert from 'node:assert/strict';

// The coach handoff (docs/plans/web-app P2): the build step composes a
// prompt the member copies into their own AI app, without writing the plan;
// the page then shows the program that app saved, marked as the coach's,
// and composes an ask for a change. The AI app's save is stood in for by a
// direct program write plus a history answer naming the coach as its writer
// (test/program.test.ts pins what the history says of a real one).
export async function coachHandoffJourney({ page, origin, apiCall, width = 1280 }) {
  await page.setViewportSize({ width, height: 1000 });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const meta = state => (typeof state.plan.meta === 'string' ? JSON.parse(state.plan.meta) : state.plan.meta);
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  let state = await apiCall('PUT', '/api/plan/active', { name: 'Coach handoff' });
  const make = async (name, exercise_ids) => {
    const made = await apiCall('POST', '/api/workouts', { name, exercise_ids, expected_plan_id: state.plan.id, expected_version: state.plan.version });
    state = await apiCall('GET', '/api/state');
    return state.plan.workouts.find(workout => workout.id === made.id);
  };
  const easy = await make('Easy run', ['ex_outdoor_run']);
  await apiCall('PATCH', `/api/workouts/${easy.id}/exercises/${easy.exercises[0].id}`, { run_steps: [{ kind: 'work', duration_s: 1800 }], expected_version: state.plan.version });
  state = await apiCall('GET', '/api/state');
  const core = await make('Evening core', ['ex_plank']);
  await apiCall('PUT', '/api/plan/schedule', { week: { mon: easy.id, wed: easy.id, thu: core.id }, extras: { mon: [core.id] },
    expected_plan_id: state.plan.id, expected_version: state.plan.version });
  state = await apiCall('GET', '/api/state');
  const fits = async what => assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `${what} fits the ${width}px viewport.`);

  // The build step offers the coach as another way through, and says so before anything is typed.
  await page.goto(`${origin}/#block`);
  await page.getByRole('button', { name: 'Build a program', exact: true }).click();
  const creation = page.locator('.block-setup');
  await creation.getByRole('textbox', { name: 'Name (optional)', exact: true }).fill('Spring build');
  await creation.getByRole('spinbutton', { name: 'Weeks', exact: true }).fill('4');
  await creation.getByRole('button', { name: 'Continue', exact: true }).click();
  await creation.getByRole('heading', { name: 'How much will the program build?', exact: true }).waitFor();
  const easyRow = creation.getByRole('region', { name: 'Easy run', exact: true });
  await easyRow.getByRole('combobox', { name: 'Easy run: how it builds', exact: true }).selectOption('own');
  await easyRow.getByRole('textbox', { name: 'Easy run: time by week 3, in min', exact: true }).fill('40');
  await easyRow.getByRole('button', { name: 'Done', exact: true }).click();
  await creation.getByRole('button', { name: 'Have your coach draft it', exact: true }).click();
  await creation.getByRole('heading', { name: 'Have your coach draft it', exact: true }).waitFor();
  assert.equal(await creation.getByRole('button', { name: 'Continue', exact: true }).count(), 0, 'The coach card has one next action.');
  // No AI app has access: the card says so, points to Settings, and nothing in the program needs one.
  await creation.getByText('No AI app is connected to Très Fort yet.').waitFor();
  assert.equal(await creation.getByRole('link', { name: 'Connect one in Settings', exact: true }).getAttribute('href'), '#settings/coach');
  // The prompt is what is on the page: the length, each workout from start to finish, what repeats beside it.
  const sends = creation.getByRole('complementary', { name: 'What it sends', exact: true });
  const prompt = sends.getByRole('textbox', { name: 'What it sends: the prompt', exact: true });
  const first = await prompt.inputValue();
  assert.match(first, /^Build me a training program in Très Fort\./);
  assert.match(first, /Length: 4 weeks, from /);
  assert.match(first, /Name: Spring build/);
  assert.match(first, /- Easy run, Mon and Wed: 30 min in week 1, building to 40 min by week 3\./);
  assert.match(first, /Leave these alone\. They repeat every week beside the program: Evening core \(Mon and Thu\)\./);
  assert.match(first, /Save one program with set_program, starting \d{4}-\d{2}-\d{2}/);
  assert.equal(first.includes(easy.id) || first.includes(state.plan.id), false, 'The prompt names workouts, not ids.');
  // What the member types joins it as they type.
  await creation.getByRole('textbox', { name: 'Anything else it should know?', exact: true }).fill('Two runs a week, never on Friday.');
  assert.match(await prompt.inputValue(), /What I want, in my words:\n"Two runs a week, never on Friday\."/);
  // The text is the member's to change; changed, it stops following the page until they ask for it again.
  await prompt.fill('My own words for my coach.');
  await sends.getByText('You changed this text, so it no longer follows the page.').waitFor();
  await sends.getByRole('button', { name: 'Write it again from the page', exact: true }).click();
  assert.match(await prompt.inputValue(), /^Build me a training program in Très Fort\./);
  await fits('The coach card');
  // Copying writes nothing to the plan.
  await creation.getByRole('button', { name: 'Copy the prompt', exact: true }).click();
  const waiting = creation.getByRole('status').filter({ hasText: 'Waiting for your coach' });
  await waiting.waitFor();
  assert.match(await waiting.innerText(), /Copied at \d{1,2}:\d{2} (AM|PM)\./);
  assert.equal(await clipboard(), await prompt.inputValue());
  let after = await apiCall('GET', '/api/state');
  assert.equal(after.plan.version, state.plan.version, 'Copying the prompt leaves the plan as it was.');
  assert.equal(meta(after).program, undefined);
  // Building it by hand is one step back, with the rows and the words kept.
  await creation.getByRole('button', { name: 'Back to building it myself', exact: true }).click();
  await creation.getByRole('heading', { name: 'How much will the program build?', exact: true }).waitFor();
  assert.match(await easyRow.innerText(), /30 min → 40 min/);
  await creation.getByRole('button', { name: 'Have your coach draft it', exact: true }).click();
  assert.equal(await creation.getByRole('textbox', { name: 'Anything else it should know?', exact: true }).inputValue(), 'Two runs a week, never on Friday.');
  await waiting.waitFor();

  // The AI app saves a program. Back on the page, the draft steps aside and the program is marked as the coach's.
  const weeks = Array.from({ length: 4 }, (_, index) => ({ week: { mon: easy.id, wed: easy.id },
    targets: { [easy.exercises[0].id]: { run_steps: [{ kind: 'work', duration_s: 1800 + index * 300 }] } } }));
  const start = await page.evaluate(() => {
    const now = new Date(), monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    return `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
  });
  await apiCall('PUT', '/api/plan/program', { program: { name: 'Coach build', start, repeat: false, workout_ids: [easy.id], weeks }, expected_version: state.plan.version });
  state = await apiCall('GET', '/api/state');
  const savedAt = Date.now();
  let writer = 'mcp';
  await page.route('**/api/plan/history?*', route => route.fulfill({ json: { plan_id: state.plan.id, current_version: state.plan.version, next_before_version: null,
    items: [{ version: state.plan.version, actor: writer, operation: 'set_program', reason: null, created_at: savedAt, summary: null, previous_version: state.plan.version - 1, affected: [] }] } }));
  await waiting.getByRole('button', { name: 'Check now', exact: true }).click();
  const used = page.getByRole('status', { name: 'Your draft', exact: true });
  await used.waitFor();
  assert.match(await used.innerText(), /A program was saved after you copied the prompt at \d{1,2}:\d{2} (AM|PM)/);
  assert.equal(await page.locator('.block-setup').count(), 0, 'The setup steps aside for the saved program.');
  await page.getByRole('heading', { name: 'Coach build', exact: true }).waitFor();
  await used.getByRole('button', { name: 'Discard my draft', exact: true }).click();
  await used.waitFor({ state: 'detached' });
  const banner = page.getByRole('region', { name: 'Saved by your coach', exact: true });
  await banner.waitFor();
  assert.match(await banner.innerText(), /Your coach saved this program today at \d{1,2}:\d{2} (AM|PM)/);
  await fits('The program an AI app saved');

  // A change is asked the same way: a ready-made ask or the member's own, copied as a prompt about this program.
  await banner.getByRole('button', { name: 'Ask for a change', exact: true }).click();
  const asking = page.getByRole('region', { name: 'Ask your coach', exact: true });
  await asking.waitFor();
  const askText = asking.getByRole('textbox', { name: 'What it sends: the prompt', exact: true });
  assert.match(await askText.inputValue(), /\(Ask me what I want changed\.\)/);
  await asking.getByRole('group', { name: 'Ready-made asks', exact: true }).getByRole('button', { name: 'Make next week lighter', exact: true }).click();
  assert.match(await askText.inputValue(), /^Change my training program in Très Fort\./);
  assert.match(await askText.inputValue(), /The program: Coach build, 4 weeks from .* It is week 1 of 4 now/);
  assert.match(await askText.inputValue(), /Its workouts: Easy run \(Mon and Wed\)\./);
  assert.match(await askText.inputValue(), /What I want:\n"Make next week lighter\."/);
  await asking.getByRole('textbox', { name: 'What do you want changed?', exact: true }).fill('Move Wednesday’s run to Thursday.');
  await asking.getByRole('button', { name: 'Copy the prompt', exact: true }).click();
  await asking.getByRole('status').filter({ hasText: /Copied at \d{1,2}:\d{2}/ }).waitFor();
  assert.match(await clipboard(), /What I want:\n"Move Wednesday’s run to Thursday\."/);
  await fits('The ask for a change');
  await asking.getByRole('button', { name: 'Close', exact: true }).click();
  await asking.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Ask your coach', exact: true }).click();
  await asking.waitFor();
  await asking.getByRole('button', { name: 'Close', exact: true }).click();
  after = await apiCall('GET', '/api/state');
  assert.equal(after.plan.version, state.plan.version, 'Asking for a change writes nothing.');

  // Looks good puts the note away for good; a later save by the coach would bring a new one.
  await banner.getByRole('button', { name: 'Looks good', exact: true }).click();
  await banner.waitFor({ state: 'detached' });
  await page.reload();
  await page.getByRole('heading', { name: 'Coach build', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Week by week', exact: true }).waitFor();
  assert.equal(await banner.count(), 0, 'The note stays away after a reload.');
  // A program the member saved themselves carries no coach note.
  writer = 'web';
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('tresfort.coachSeen.')) localStorage.removeItem(key); });
  const answered = page.waitForResponse(response => new URL(response.url()).pathname === '/api/plan/history');
  await page.reload();
  await answered;
  await page.getByRole('heading', { name: 'Week by week', exact: true }).waitFor();
  assert.equal(await banner.count(), 0, 'A program the member saved is not marked as the coach’s.');
  await page.unroute('**/api/plan/history?*');
}
