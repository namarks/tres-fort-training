import assert from 'node:assert/strict';

// A training block beside the repeating week (docs/plans/web-app P2): the
// Block tab starts one in three steps and a single plan version, fills its
// weeks from each workout's start and finish, shapes its days and weeks without touching
// what repeats every week, and ends it with one week carried on.
export async function blockBesideWeekJourney({ page, origin, apiCall, width = 1280 }) {
  await page.setViewportSize({ width, height: 1000 });
  const meta = state => (typeof state.plan.meta === 'string' ? JSON.parse(state.plan.meta) : state.plan.meta);
  const entries = (pattern, day) => [pattern.week[day], ...(pattern.extras?.[day] ?? [])].filter(Boolean);
  let state = await apiCall('PUT', '/api/plan/active', { name: 'Block beside week' });
  const make = async (name, exercise_ids) => {
    const made = await apiCall('POST', '/api/workouts', { name, exercise_ids, expected_plan_id: state.plan.id, expected_version: state.plan.version });
    state = await apiCall('GET', '/api/state');
    return state.plan.workouts.find(workout => workout.id === made.id);
  };
  const strength = await make('Strength A', ['ex_bench']);
  const tempo = await make('Tempo run', ['ex_outdoor_run']);
  const core = await make('Evening core', ['ex_plank']);
  const tempoSlot = tempo.exercises[0].id;
  const ownSteps = [{ kind: 'warmup', duration_s: 600 }, { kind: 'work', duration_s: 1200 }];
  await apiCall('PATCH', `/api/workouts/${tempo.id}/exercises/${tempoSlot}`, { run_steps: ownSteps, expected_version: state.plan.version });
  state = await apiCall('GET', '/api/state');
  await apiCall('PUT', '/api/plan/schedule', {
    week: { mon: strength.id, wed: core.id, fri: tempo.id }, extras: { mon: [core.id], fri: [core.id] },
    times: { mon: { [strength.id]: '06:30', [core.id]: '21:00' } }, expected_plan_id: state.plan.id, expected_version: state.plan.version });
  state = await apiCall('GET', '/api/state');
  const fits = async what => assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `${what} fits the ${width}px viewport.`);
  const sections = page.getByRole('navigation', { name: 'Plan sections', exact: true });

  // With no block, the repeating week says only what it does.
  await page.goto(`${origin}/#plan`);
  await page.getByText('Fills every week below', { exact: true }).waitFor();
  assert.equal(await page.getByText('Alongside your program', { exact: true }).count(), 0);
  await page.getByRole('link', { name: 'Explore training programs', exact: true }).click();
  await page.getByRole('heading', { name: 'Plan how your workouts change each week.', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Build a program', exact: true }).click();
  const creation = page.locator('.block-setup');
  // Step 1: what it is for. With no event it is a number of weeks, and nothing leaves the Block tab.
  await creation.getByRole('heading', { name: 'What are you training for?', exact: true }).waitFor();
  assert(await creation.getByRole('radio', { name: /^A set number of weeks/ }).isChecked());
  assert.equal(await page.getByRole('link', { name: 'Start one for an event', exact: true }).count(), 0, 'There is one way to start a block.');
  await creation.getByRole('textbox', { name: 'Name (optional)', exact: true }).fill('Spring build');
  await creation.getByRole('spinbutton', { name: 'Weeks', exact: true }).fill('3');
  await fits('Step 1 of the block setup');
  await creation.getByRole('button', { name: 'Continue', exact: true }).click();
  // Step 2: what the program builds. Main workouts start in it; what sits beside them stays every week.
  await creation.getByRole('heading', { name: 'How much will the program build?', exact: true }).waitFor();
  const liftRow = creation.getByRole('region', { name: 'Strength A', exact: true });
  const runRow = creation.getByRole('region', { name: 'Tempo run', exact: true });
  const besideRow = creation.getByRole('region', { name: 'Stays the same every week', exact: true });
  const benchSlot = strength.exercises[0], baseReps = benchSlot.target_reps;
  // The build is set once for the whole program. Each workout starts out following it: the run takes its share
  // of the running, and the lift stays as written while a run builds.
  const whole = creation.getByRole('region', { name: 'The whole program', exact: true });
  const running = whole.getByRole('group', { name: 'How much the running builds', exact: true });
  const liftStance = liftRow.getByRole('combobox', { name: 'Strength A: how it builds', exact: true });
  const runStance = runRow.getByRole('combobox', { name: 'Tempo run: how it builds', exact: true });
  assert.equal(await running.getByRole('button', { name: 'Steady · +40%', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual([await liftStance.inputValue(), await runStance.inputValue()], ['shared', 'shared']);
  const shared = (await runRow.innerText()).match(/20 min → (\d+) min/);
  assert(shared, 'A row says where the workout starts and where it gets to, before anything is opened.');
  assert.match(await liftRow.innerText(), /every week/);
  await running.getByRole('button', { name: 'A lot · +60%', exact: true }).click();
  const more = (await runRow.innerText()).match(/20 min → (\d+) min/);
  assert(more && Number(more[1]) > Number(shared[1]), 'A bigger build for the program is a bigger share for the run.');
  await running.getByRole('button', { name: 'Hold', exact: true }).click();
  assert.match(await runRow.innerText(), /20 min every week/);
  await running.getByRole('button', { name: 'Steady · +40%', exact: true }).click();
  assert.match(await runRow.innerText(), new RegExp(`20 min → ${shared[1]} min`));
  // The lifts can take a step with the program too, or stay as written.
  const lifts = whole.getByRole('group', { name: 'How the lifts and routines build', exact: true });
  assert.equal(await lifts.getByRole('button', { name: 'Stay as written', exact: true }).getAttribute('aria-pressed'), 'true');
  await lifts.getByRole('button', { name: 'A step every week', exact: true }).click();
  assert.match(await liftRow.innerText(), /→/);
  await lifts.getByRole('button', { name: 'Stay as written', exact: true }).click();
  assert.doesNotMatch(await liftRow.innerText(), /→/);
  assert.equal(await creation.getByRole('region', { name: 'Evening core', exact: true }).count(), 0);
  assert.match(await besideRow.innerText(), /Evening core/);
  // A workout following the program has nothing to type; one with a target of its own has its start and finish.
  await liftRow.getByRole('button', { name: 'Change Strength A', exact: true }).click();
  assert.equal(await liftRow.getByRole('textbox').count(), 0);
  await liftRow.getByText(/^It takes its share of the program’s build above\./).waitFor();
  await liftStance.selectOption('own');
  await liftRow.getByRole('textbox', { name: `Strength A: reps by week 3, in reps`, exact: true }).fill(String(baseReps + 2));
  await liftRow.getByRole('button', { name: 'Done', exact: true }).click();
  assert.match(await liftRow.innerText(), new RegExp(`${baseReps}.*→.*${baseReps + 2}`, 's'));
  // The run is set to stay level: its start and finish are typed, not picked from a rule.
  await runStance.selectOption('own');
  assert.equal(await runRow.getByRole('textbox', { name: 'Tempo run: time in week 1, in min', exact: true }).inputValue(), '20');
  await runRow.getByRole('textbox', { name: 'Tempo run: time by week 3, in min', exact: true }).fill('26');
  assert.match(await runRow.getByRole('list', { name: 'Tempo run, week by week', exact: true }).innerText(), /20 min.*23 min.*26 min/s);
  // A pace moves from a start to a finish with the weeks.
  await runRow.getByRole('group', { name: 'Tempo run: aim for', exact: true }).getByRole('button', { name: 'Pace', exact: true }).click();
  await runRow.getByRole('textbox', { name: /^Tempo run: pace in week 1, per / }).fill('8:00');
  await runRow.getByRole('textbox', { name: /^Tempo run: pace by week 3, per / }).fill('7:40');
  assert.match(await runRow.getByRole('list', { name: 'Tempo run, week by week', exact: true }).innerText(), /8:00.*7:50.*7:40/s);
  await runRow.getByRole('group', { name: 'Tempo run: aim for', exact: true }).getByRole('button', { name: 'No target', exact: true }).click();
  await runRow.getByRole('textbox', { name: 'Tempo run: time by week 3, in min', exact: true }).fill('20');
  await runRow.getByRole('button', { name: 'Done', exact: true }).click();
  assert.match(await runRow.innerText(), /20 min every week/);
  // A workout is added to the program by type, without leaving the setup, and then given its days.
  await creation.getByRole('group', { name: 'Add to the program', exact: true }).getByRole('button', { name: 'Other', exact: true }).click();
  const adding = creation.getByRole('region', { name: 'Add to the program', exact: true });
  await adding.getByRole('textbox', { name: 'What is it?', exact: true }).fill('Hill walk');
  await adding.getByRole('button', { name: 'Add to the program', exact: true }).click();
  const walkRow = creation.getByRole('region', { name: 'Hill walk', exact: true });
  await walkRow.waitFor();
  state = await apiCall('GET', '/api/state');
  const walk = state.plan.workouts.find(workout => workout.name === 'Hill walk');
  assert(walk && walk.exercises.length === 0, 'The new activity is saved as a workout.');
  assert.equal(meta(state).program, undefined, 'Adding to the setup does not start the block.');
  await creation.getByRole('button', { name: 'Continue', exact: true }).click();
  await creation.getByText('Pick at least one day for Hill walk.', { exact: true }).waitFor();
  await walkRow.getByRole('group', { name: 'Hill walk: days in the program', exact: true }).getByRole('button', { name: 'Saturday', exact: true }).click();
  await walkRow.getByRole('button', { name: 'Done', exact: true }).click();
  await fits('Step 2 of the block setup');
  await creation.getByRole('button', { name: 'Continue', exact: true }).click();
  // Step 3: every week as a calendar. A week changed by hand is marked, and can go back to how it builds.
  await creation.getByRole('heading', { name: 'Check each week', exact: true }).waitFor();
  const calendar = creation.getByRole('table', { name: 'The program, week by week', exact: true });
  assert.match(await calendar.innerText(), /Hill walk/);
  assert.match(await calendar.innerText(), /Evening core/);
  await calendar.getByRole('button', { name: /^Strength A, week 2, Monday: / }).click();
  const weekTwo = calendar.getByRole('region', { name: 'Strength A, week 2', exact: true });
  await weekTwo.getByRole('textbox', { name: 'Strength A, week 2: reps, in reps', exact: true }).fill(String(baseReps + 5));
  await calendar.getByRole('button', { name: new RegExp(`^Strength A, week 2, Monday: .*${baseReps + 5}.*Changed by you`) }).waitFor();
  await weekTwo.getByRole('button', { name: 'Back to how it builds', exact: true }).click();
  await calendar.getByRole('button', { name: new RegExp(`^Strength A, week 2, Monday: [^.]*${baseReps + 1}[^.]*\\. Change this week$`) }).waitFor();
  // One week's days are its own: the walk moves to Sunday in week 3 only.
  await calendar.getByRole('button', { name: /^Hill walk, week 3, Saturday: / }).click();
  const walkWeek = calendar.getByRole('group', { name: 'Hill walk: days in week 3', exact: true });
  await walkWeek.getByRole('button', { name: 'Saturday', exact: true }).click();
  await walkWeek.getByRole('button', { name: 'Sunday', exact: true }).click();
  await calendar.getByRole('button', { name: /^Hill walk, week 3, Sunday: / }).waitFor();
  await calendar.getByRole('region', { name: 'Hill walk, week 3', exact: true }).getByRole('button', { name: 'Done', exact: true }).click();
  if (width > 640) await fits('Step 3 of the block setup');
  const writes = [];
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && pathname.startsWith('/api/plan/')) writes.push(`${request.method()} ${pathname}`);
  });
  await creation.getByRole('button', { name: 'Start program', exact: true }).click();
  await page.getByRole('heading', { name: 'Week by week', exact: true }).waitFor();
  assert.deepEqual(writes, ['PUT /api/plan/program'], 'The block and the week it leaves are one write.');
  let after = await apiCall('GET', '/api/state');
  assert.equal(after.plan.version, state.plan.version + 1, 'Starting a block is one plan version.');
  let program = meta(after).program;
  assert.deepEqual(program.workout_ids, [strength.id, tempo.id, walk.id]);
  assert.equal(program.weeks.length, 3);
  assert.equal(program.weeks[0].targets?.[benchSlot.id], undefined, 'Week 1 starts from the workout’s own targets.');
  assert.equal(program.weeks[1].targets[benchSlot.id].target_reps, baseReps + 1, 'The rule filled week 2.');
  assert.equal(program.weeks[2].targets[benchSlot.id].target_reps, baseReps + 2, 'The rule filled week 3.');
  assert.deepEqual(entries(program.weeks[1], 'sat'), [walk.id]);
  assert.deepEqual([entries(program.weeks[2], 'sat'), entries(program.weeks[2], 'sun')], [[], [walk.id]], 'Week 3 has the walk on its own day.');
  // Stored weeks hold the whole day, so every app shows the block and the week together.
  assert.deepEqual(entries(program.weeks[0], 'mon'), [strength.id, core.id]);
  assert.deepEqual(entries(program.weeks[2], 'fri'), [tempo.id, core.id]);
  assert.deepEqual(entries(program.weeks[0], 'wed'), [core.id]);
  for (const day of ['mon', 'fri']) assert.deepEqual(entries(after.plan.schedule, day), [core.id], 'The block’s workouts left the repeating week.');
  assert.equal(after.plan.schedule.times.mon[strength.id], '06:30', 'A block workout keeps its time of day.');

  // The Training program tab: each of the program's workouts as one row, read back from the weeks it filled,
  // then every week as the same calendar, with what carries on beside it.
  const builds = page.getByRole('region', { name: 'How it builds', exact: true });
  assert.equal(await builds.locator('.build-row').count(), 3, 'Only the program’s own workouts have rows.');
  const beside = page.locator('.block-beside-line');
  assert.match(await beside.innerText(), /Evening core/);
  assert.doesNotMatch(await beside.innerText(), /Strength A/);
  const strengthRow = builds.getByRole('region', { name: 'Strength A', exact: true });
  const tempoRow = builds.getByRole('region', { name: 'Tempo run', exact: true });
  assert.match(await strengthRow.innerText(), new RegExp(`${baseReps}[^→]*→[^→]*${baseReps + 2}`, 's'));
  assert.match(await tempoRow.innerText(), /20 min every week/);
  assert.match(await builds.getByRole('region', { name: 'Hill walk', exact: true }).innerText(), /Days vary by week.*An activity: the same every week/s);
  const program3 = page.getByRole('table', { name: 'The program, week by week', exact: true });
  await program3.getByRole('rowheader', { name: /Week 1 · now/ }).waitFor();
  assert.match(await program3.innerText(), /Evening core/);
  await fits('The Training program tab');

  // Moving a program workout changes every week from this one on and nothing else.
  await strengthRow.getByRole('button', { name: 'Change Strength A', exact: true }).click();
  const days = strengthRow.getByRole('group', { name: 'Strength A: days in every week of the program', exact: true });
  await days.getByRole('button', { name: 'Thursday', exact: true }).click();
  assert.equal(await days.getByRole('button', { name: 'Thursday', exact: true }).getAttribute('aria-pressed'), 'true');
  await program3.getByRole('button', { name: /^Strength A, week 3, Thursday: / }).waitFor();
  // A new finish is shown as the weeks it would fill, and is written only when chosen.
  const fill = strengthRow.getByRole('button', { name: 'Fill weeks 1 to 3', exact: true });
  assert(await fill.isDisabled(), 'Nothing to fill until the build is changed.');
  await strengthRow.getByRole('textbox', { name: 'Strength A: reps by week 3, in reps', exact: true }).fill(String(baseReps + 4));
  assert.match(await strengthRow.getByRole('list', { name: /^Strength A, weeks 1 to 3 as they would be filled$/ }).innerText(),
    new RegExp(`× ${baseReps}\\b.*× ${baseReps + 2}\\b.*× ${baseReps + 4}\\b`, 's'));
  await program3.getByRole('button', { name: new RegExp(`^Strength A, week 3, Monday: [^.]*${baseReps + 2}[^.]*\\.`) }).waitFor();
  await fill.click();
  await program3.getByRole('button', { name: new RegExp(`^Strength A, week 3, Monday: [^.]*${baseReps + 4}[^.]*\\.`) }).waitFor();
  assert.match(await strengthRow.innerText(), new RegExp(`${baseReps}[^→]*→[^→]*${baseReps + 4}`, 's'));
  // One week typed in the calendar is that week's alone, and is marked as set apart from the build.
  await program3.getByRole('button', { name: /^Strength A, week 2, Monday: / }).click();
  const liftWeek = program3.getByRole('region', { name: 'Strength A, week 2', exact: true });
  const weekReps = liftWeek.getByRole('textbox', { name: 'Strength A, week 2: reps, in reps', exact: true });
  await weekReps.fill(String(baseReps + 1));
  await weekReps.press('Enter');
  await program3.getByRole('button', { name: new RegExp(`^Strength A, week 2, Monday: [^.]*${baseReps + 1}[^.]*\\. Set apart from how it builds\\.`) }).waitFor();
  await program3.getByRole('button', { name: new RegExp(`^Strength A, week 3, Monday: [^.]*${baseReps + 4}[^.]*\\. Change this week$`) }).waitFor();
  assert.match(await strengthRow.innerText(), /1 week differs/);
  await liftWeek.getByRole('button', { name: 'Done', exact: true }).click();
  // One week of the planned run asks for more: every step of it can be opened from its week.
  await program3.getByRole('button', { name: /^Tempo run, week 2, Friday: 20 min\./ }).click();
  await program3.getByRole('region', { name: 'Tempo run, week 2', exact: true }).getByRole('button', { name: 'Edit every step of week 2’s run', exact: true }).click();
  const run = page.getByRole('form', { name: 'Plan Outdoor Run', exact: true });
  await run.getByRole('heading', { name: 'Tempo run, week 2', exact: true }).waitFor();
  await run.getByRole('textbox', { name: 'Step 2: time', exact: true }).fill('25:00');
  await run.getByRole('button', { name: 'Use for week 2', exact: true }).click();
  await run.waitFor({ state: 'hidden' });
  await program3.getByRole('button', { name: /^Tempo run, week 2, Friday: 25 min\./ }).waitFor();
  // A week's own tools open under it.
  await program3.getByRole('button', { name: 'Edit week 3', exact: true }).click();
  await program3.getByRole('region', { name: 'Week 3', exact: true }).getByRole('textbox', { name: 'Week 3 label', exact: true }).fill('Peak');
  await program3.getByRole('rowheader', { name: /Week 3.*Peak/s }).waitFor();
  await program3.getByRole('region', { name: 'Week 3', exact: true }).getByRole('button', { name: 'Done', exact: true }).click();
  if (width > 640) await fits('The Training program tab with changes');
  assert.equal((await apiCall('GET', '/api/state')).plan.version, after.plan.version, 'Nothing is saved until Save changes.');
  await page.getByRole('button', { name: 'Save changes', exact: true }).first().click();
  await page.getByText('Unsaved changes to your program.', { exact: true }).waitFor({ state: 'hidden' });
  after = await apiCall('GET', '/api/state');
  program = meta(after).program;
  for (const week of program.weeks) {
    assert.deepEqual(entries(week, 'mon'), [strength.id, core.id]);
    assert.deepEqual(entries(week, 'thu'), [strength.id]);
  }
  assert.deepEqual(program.weeks.map(week => week.targets?.[benchSlot.id]?.target_reps ?? baseReps), [baseReps, baseReps + 1, baseReps + 4],
    'The refilled build, with week 2 as typed.');
  assert.equal(program.weeks[2].label, 'Peak');
  assert.deepEqual(JSON.parse(program.weeks[1].targets[tempoSlot].run_steps)[1], { kind: 'work', duration_s: 1500 });
  assert.equal(program.weeks[0].targets?.[tempoSlot], undefined, 'Other weeks keep the workout’s own run.');
  assert.deepEqual(JSON.parse(after.plan.workouts.find(workout => workout.id === tempo.id).exercises[0].run_steps), ownSteps, 'The workout itself is unchanged.');
  assert.deepEqual(entries(after.plan.schedule, 'thu'), [], 'The repeating week is untouched by a block change.');

  // A change to the repeating week reaches every block week and leaves the block's own alone.
  await apiCall('PUT', '/api/plan/schedule', { week: { ...after.plan.schedule.week, tue: core.id }, extras: after.plan.schedule.extras ?? {},
    expected_plan_id: after.plan.id, expected_version: after.plan.version });
  after = await apiCall('GET', '/api/state');
  program = meta(after).program;
  for (const week of program.weeks) {
    assert.deepEqual(entries(week, 'tue'), [core.id]);
    assert.deepEqual(entries(week, 'thu'), [strength.id]);
  }
  assert.deepEqual(program.workout_ids, [strength.id, tempo.id, walk.id]);
  await page.reload();
  await page.getByRole('heading', { name: 'Week by week', exact: true }).waitFor();

  // The Schedule tab draws the two apart and sends block changes to the Block tab.
  await sections.getByRole('link', { name: 'Schedule', exact: true }).click();
  await page.getByText('Alongside your program', { exact: true }).waitFor();
  const strip = page.locator('.block-strip');
  assert.match(await strip.innerText(), /Spring build/);
  assert.match(await strip.innerText(), /Week 1 of 3/);
  const blockDay = page.locator('.week-row.in-block').getByRole('gridcell', { name: /from your program: Strength A/ }).first();
  await blockDay.waitFor();
  if (width > 640) assert((await page.locator('.week-row.in-block .chip.own').count()) > 0, 'Block workouts are marked on their dates.');
  await fits('The Schedule tab with a block');
  await strip.getByRole('link', { name: 'Open the program', exact: true }).click();
  await page.getByRole('heading', { name: 'Week by week', exact: true }).waitFor();

  // Ending the block can keep one of its weeks going every week.
  await page.getByRole('button', { name: 'End program', exact: true }).first().click();
  const ending = page.getByRole('region', { name: 'End Spring build?', exact: true });
  await ending.getByRole('combobox', { name: 'Week to keep going', exact: true }).selectOption({ label: '2' });
  assert(await ending.getByRole('radio', { name: /^Keep week/ }).isChecked());
  await fits('The end-block choice');
  await ending.getByRole('button', { name: 'End program', exact: true }).click();
  await page.getByRole('heading', { name: 'Plan how your workouts change each week.', exact: true }).waitFor();
  const ended = await apiCall('GET', '/api/state');
  assert.equal(meta(ended).program, undefined);
  assert.equal(ended.plan.version, after.plan.version + 1, 'Ending is one plan version.');
  assert.deepEqual(entries(ended.plan.schedule, 'mon'), [strength.id, core.id]);
  assert.deepEqual(entries(ended.plan.schedule, 'thu'), [strength.id]);
  assert.deepEqual(entries(ended.plan.schedule, 'fri'), [tempo.id, core.id]);
  assert.deepEqual(entries(ended.plan.schedule, 'tue'), [core.id]);
  assert.deepEqual(JSON.parse(ended.plan.workouts.find(workout => workout.id === tempo.id).exercises[0].run_steps)[1],
    { kind: 'work', duration_s: 1500 }, 'The kept week’s targets are saved to its workouts.');
  await sections.getByRole('link', { name: 'Schedule', exact: true }).click();
  await page.getByText('Fills every week below', { exact: true }).waitFor();
  assert.equal(await page.locator('.block-strip').count(), 0);
  await fits('The Schedule tab');
}
