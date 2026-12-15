import { describe, expect, it } from 'vitest';
import { applyingBuild, peakWeek, setupRule, weekRoles, type ToRule } from '../src/blockBuild';
import { weekRunning } from '../src/blockLayers';
import { parseWeekAmount, sharedRules, type OverallBuild, type SharedRow, type Stance } from '../src/sharedBuild';
import type { ProgramBody } from '../src/blocks';
import type { Slot, Workout } from '../src/model';

function slot(overrides: Partial<Slot>): Slot {
  return {
    id: 's1', workout_id: 'w1', exercise_id: 'ex_squat', order_index: 0,
    target_sets: 3, target_reps: 8, target_reps_max: null, target_rpe: null,
    rest_seconds: 120, target_weight: 53, target_weight_unit: 'lb', target_duration_s: null,
    progression: null, run_steps: null, cues: null, is_warmup: 0, created_at: 0, updated_at: 0,
    exercise_name: 'Kettlebell Swing', exercise_unit: 'lb', exercise_muscle: 'legs', exercise_modality: 'kettlebell',
    exercise_laterality: 'bilateral', exercise_load_mode: 'total', exercise_demo_slug: null,
    ...overrides,
  };
}
function workout(id: string, name: string, exercises: Slot[] = []): Workout {
  return { id, plan_id: 'p1', name, day_label: null, order_index: 0, notes: null, created_at: 0, updated_at: 0, archived_at: null, exercises };
}
const run = (id: string, steps: unknown) => slot({
  id, exercise_id: 'ex_outdoor_run', exercise_name: 'Outdoor Run', exercise_modality: 'cardio',
  target_sets: 1, target_reps: 1, target_weight: null, run_steps: JSON.stringify(steps),
});
const MILE = 1609.344;
const easy = workout('easy', 'Easy run', [run('easy-slot', [{ kind: 'work', duration_s: 1800 }])]);
const tempo = workout('tempo', 'Tempo run', [run('tempo-slot', [{ kind: 'warmup', duration_s: 600 }, { kind: 'work', duration_s: 1200 }, { kind: 'cooldown', duration_s: 300 }])]);
const long = workout('long', 'Long run', [run('long-slot', [{ kind: 'work', distance_m: 6 * MILE }])]);
const intervals = workout('intervals', 'Intervals', [run('int', [
  { kind: 'warmup', duration_s: 600 }, { repeat: 4, steps: [{ kind: 'work', duration_s: 180 }, { kind: 'recovery', duration_s: 120 }] }, { kind: 'cooldown', duration_s: 600 },
])]);
const lift = workout('lift', 'KB Strength A', [slot({ id: 'swing' }), slot({ id: 'deadlift', order_index: 1, target_weight: 70 })]);
const plank = workout('plank', 'Core', [slot({ id: 'plank-slot', exercise_modality: 'timed', target_reps: 1, target_weight: null, target_duration_s: 45 })]);
const soccer = workout('soccer', 'Soccer');

const WEEKS = 8;
const roles = weekRoles(WEEKS, 4, true);
const building = roles.filter((role) => role === 'build').length;
const peak = peakWeek(WEEKS, 4, true);
const row = (entry: Workout, days: number, stance: Stance = 'shared', own?: ToRule): SharedRow =>
  ({ workout: entry, days, stance, own: own ?? setupRule(entry, undefined, true, building) });
const none = { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null };
const DAYS = ['mon', 'wed', 'sat', 'sun'] as const;

/** The program the rules fill, each workout on as many days as its row says. */
function filled(rows: SharedRow[], overall: OverallBuild): ProgramBody {
  const week = { ...none } as Record<string, string | null>;
  const extras: Record<string, string[]> = {};
  let at = 0;
  for (const entry of rows) for (let day = 0; day < entry.days; day += 1) {
    const name = DAYS[at % DAYS.length]!;
    if (week[name] == null) week[name] = entry.workout.id; else (extras[name] ??= []).push(entry.workout.id);
    at += 1;
  }
  let program: ProgramBody = { start: '2026-12-14', repeat: false, workout_ids: rows.map((entry) => entry.workout.id),
    weeks: Array.from({ length: WEEKS }, () => ({ week: { ...week }, ...(Object.keys(extras).length ? { extras: structuredClone(extras) } : {}) })) } as ProgramBody;
  const rules = sharedRules(rows, overall, true, building);
  for (const entry of rows) program = applyingBuild(program, entry.workout, rules.get(entry.workout.id)!, { easyEvery: 4, eventWeek: true, miles: true });
  return program;
}
const live = [easy, tempo, long, intervals, lift, plank, soccer];
const seconds = (program: ProgramBody, index: number) => {
  const total = weekRunning(program, index, live);
  return total?.kind === 'time' ? total.seconds : null;
};

describe('one build for the whole program', () => {
  it('shares a multiple of the week’s running among the runs that follow it', () => {
    const rows = [row(easy, 2), row(tempo, 1)];
    const rules = sharedRules(rows, { running: { ratio: 1.4 } }, true, building);
    // 1h 35 a week now is 2h 13 at the peak: the warm-up and cool-down stay, and the rest grows by one share.
    expect(rules.get('easy')).toEqual({ kind: 'to', target: 'run_time', start: 1800, finish: 2640, shape: 'even' });
    expect(rules.get('tempo')).toEqual({ kind: 'to', target: 'run_time', start: 1200, finish: 1800, shape: 'even' });
    const program = filled(rows, { running: { ratio: 1.4 } });
    expect(seconds(program, 0)).toBe(5700);
    expect(seconds(program, peak)).toBe(7980);
    // Left out, the running holds.
    expect(sharedRules(rows, {}, true, building).get('easy')).toMatchObject({ start: 1800, finish: 1800 });
  });

  it('lets one run keep its own target while the others make up the rest of a typed peak', () => {
    const own: ToRule = { kind: 'to', target: 'run_time', start: 1200, finish: 1800, shape: 'even', aim: { type: 'none' } };
    const rows = [row(easy, 2), row(tempo, 1, 'own', own)];
    const overall: OverallBuild = { running: { kind: 'time', peak: 8400 } };
    const rules = sharedRules(rows, overall, true, building);
    expect(rules.get('tempo')).toBe(own);
    // 2h 20 less the tempo's 45 minutes leaves 47.5 minutes for each easy run.
    expect(rules.get('easy')).toMatchObject({ start: 1800, finish: 2880 });
    expect(seconds(filled(rows, overall), peak)).toBe(2 * 2880 + 900 + 1800);
    // A run that stays as written counts too, and is held level.
    const held = sharedRules([row(easy, 2), row(tempo, 1, 'same')], overall, true, building);
    expect(held.get('tempo')).toMatchObject({ kind: 'to', start: 1200, finish: 1200 });
    expect(held.get('easy')).toMatchObject({ finish: 3180 });
  });

  it('never shrinks a run in a program asked to build, and caps a share', () => {
    const big: ToRule = { kind: 'to', target: 'run_time', start: 1200, finish: 6000, shape: 'even' };
    const rules = sharedRules([row(easy, 2), row(tempo, 1, 'own', big)], { running: { ratio: 1.2 } }, true, building);
    expect(rules.get('easy')).toMatchObject({ start: 1800, finish: 1800 });
    // Asked to come down, the runs do.
    expect(sharedRules([row(easy, 2)], { running: { ratio: 0.8 } }, true, building).get('easy')).toMatchObject({ finish: 1440 });
    expect(sharedRules([row(easy, 1)], { running: { kind: 'time', peak: 36000 } }, true, building).get('easy')).toMatchObject({ finish: 7200 });
  });

  it('grows each run by the multiple when the week can’t be added up', () => {
    // A run by time beside one by distance, and repeats of minutes.
    const rules = sharedRules([row(easy, 2), row(long, 1), row(intervals, 1)], { running: { ratio: 1.4 } }, true, building);
    expect(rules.get('easy')).toMatchObject({ target: 'run_time', finish: 2520 });
    expect(rules.get('long')).toMatchObject({ target: 'run_distance', start: 6 * MILE, finish: 8.5 * MILE });
    expect(rules.get('intervals')).toMatchObject({ target: 'repeats', start: 4, finish: 6 });
    // A peak typed as a time means nothing to them: they hold.
    expect(sharedRules([row(easy, 2), row(long, 1)], { running: { kind: 'time', peak: 9000 } }, true, building).get('long'))
      .toMatchObject({ finish: 6 * MILE });
    // Repeats of minutes add up, each repeat with its recovery.
    const repeats = sharedRules([row(intervals, 1)], { running: { kind: 'time', peak: 1200 + 6 * 300 } }, true, building);
    expect(repeats.get('intervals')).toMatchObject({ start: 4, finish: 6 });
  });

  it('holds the lifts unless they are asked to build too', () => {
    const rows = [row(easy, 2), row(lift, 1), row(plank, 2), row(soccer, 1)];
    const held = sharedRules(rows, { running: { ratio: 1.4 } }, true, building);
    expect(held.get('lift')).toEqual({ kind: 'to', target: 'reps', start: 8, finish: 8, shape: 'even' });
    expect(held.get('soccer')).toEqual({ kind: 'same' });
    // A step of the first number every other week: six building weeks hold, step, hold, step.
    const slow = sharedRules(rows, { lifting: 'slow' }, true, building);
    expect(slow.get('lift')).toEqual({ kind: 'to', target: 'reps', start: 8, finish: 10, shape: 'hold' });
    expect(slow.get('plank')).toEqual({ kind: 'to', target: 'time', start: 45, finish: 55, shape: 'hold' });
    // A step of load every week, or of the first number where there is no load.
    const steady = sharedRules(rows, { lifting: 'steady' }, true, building);
    expect(steady.get('lift')).toEqual({ kind: 'to', target: 'load', start: 53, finish: 78, shape: 'even' });
    expect(steady.get('plank')).toEqual({ kind: 'to', target: 'time', start: 45, finish: 70, shape: 'even' });
    expect(steady.get('easy')).toMatchObject({ start: 1800, finish: 1800 });
    // A lift with no load written steps its reps instead.
    const bare = workout('bare', 'Bench', [slot({ id: 'bench', target_weight: null })]);
    expect(sharedRules([row(bare, 1)], { lifting: 'steady' }, true, building).get('bare'))
      .toEqual({ kind: 'to', target: 'reps', start: 8, finish: 8 + building - 1, shape: 'even' });
  });
  it('counts a run set week by week at the amount it holds', () => {
    // The tempo run kept a 20 to 30 minute target, then was set week by week: every week is 20 minutes until typed.
    const mine: ToRule = { kind: 'to', target: 'run_time', start: 1200, finish: 1800, shape: 'mine' };
    const rules = sharedRules([row(easy, 2), row(tempo, 1, 'own', mine)], { running: { kind: 'time', peak: 8400 } }, true, building);
    expect(rules.get('tempo')).toEqual(mine);
    // 8400 less the tempo run's 2100 leaves 3150 for each easy run, 52 or 53 minutes.
    expect(rules.get('easy')).toMatchObject({ start: 1800, finish: 3180 });
  });

  it('counts a run with its own target in the measure its target is typed in', () => {
    // A run written by time, given a distance target of its own, is a run by distance in the program's weeks.
    const five = workout('five', 'Steady run', [run('five-slot', [{ kind: 'work', distance_m: 5000 }])]);
    const own: ToRule = { kind: 'to', target: 'run_distance', start: 5000, finish: 6000, shape: 'even' };
    const rows = [row(easy, 1, 'own', own), row(five, 1)];
    expect(sharedRules(rows, { running: { kind: 'distance', peak: 14000 } }, false, building).get('five')).toMatchObject({ start: 5000, finish: 8000 });
    expect(sharedRules(rows, { running: { kind: 'distance', peak: 18000 } }, false, building).get('five')).toMatchObject({ finish: 12000 });
    // By a multiple, the week is 10 km now and 14 km at its peak.
    expect(sharedRules(rows, { running: { ratio: 1.4 } }, false, building).get('five')).toMatchObject({ finish: 8000 });
    // A run that builds its first step beside repeats is counted with them: 15 + 20 + 10 minutes at its peak.
    const main: ToRule = { kind: 'to', target: 'run_time', start: 600, finish: 900, shape: 'even' };
    const beside = sharedRules([row(easy, 2), row(intervals, 1, 'own', main)], { running: { kind: 'time', peak: 8400 } }, true, building);
    expect(beside.get('easy')).toMatchObject({ start: 1800, finish: 2880 });
  });

  it('counts a run inside a workout that builds a lift', () => {
    // A lift first and a 30 minute run after it: the workout builds its lift, and its run stays as written.
    const mixed = workout('mixed', 'Lift and run', [slot({ id: 'squat' }), { ...run('after', [{ kind: 'work', duration_s: 1800 }]), order_index: 1 }]);
    const rules = sharedRules([row(easy, 1), row(mixed, 1)], { running: { kind: 'time', peak: 4800 }, lifting: 'same' }, true, building);
    expect(rules.get('easy')).toMatchObject({ start: 1800, finish: 3000 });
    expect(rules.get('mixed')).toMatchObject({ target: 'reps', start: 8, finish: 8 });
  });

  it('lets the runs that follow make up a week asked to come down', () => {
    // Two 30 minute runs, one as written: 48 minutes at the peak leaves 18 for the one that follows.
    const rows = [row(easy, 1), { ...row(easy, 1, 'same'), workout: { ...easy, id: 'steady' } }];
    expect(sharedRules(rows, { running: { kind: 'time', peak: 2880 } }, true, building).get('easy')).toMatchObject({ start: 1800, finish: 1080 });
    // Warm-ups and cool-downs hold too, so the main step comes down by more than the week does.
    expect(sharedRules([row(tempo, 1)], { running: { ratio: 0.8 } }, true, building).get('tempo')).toMatchObject({ start: 1200, finish: 780 });
    // A week asked for less than what holds leaves the least a run can be.
    expect(sharedRules(rows, { running: { kind: 'time', peak: 600 } }, true, building).get('easy')).toMatchObject({ finish: 60 });
  });

  it('never rounds a build into a step down', () => {
    // 500 m is under a quarter mile's step: a fifth more rounds to a quarter mile, which is less than it started.
    const short = workout('short', 'Strides', [run('short-slot', [{ kind: 'work', distance_m: 500 }])]);
    expect(sharedRules([row(short, 1)], { running: { ratio: 1.2 } }, true, building).get('short')).toMatchObject({ start: 500, finish: 500 });
    expect(sharedRules([row(short, 1)], { running: { ratio: 1.6 } }, true, building).get('short')).toMatchObject({ start: 500, finish: 0.5 * MILE });
    // A week asked to come down still does.
    expect(sharedRules([row(easy, 2)], { running: { kind: 'time', peak: 3000 } }, true, building).get('easy')).toMatchObject({ start: 1800, finish: 1500 });
  });

  it('reads a week of running as it is typed', () => {
    for (const text of ['2h 20', '2h20', '2:20', '2h 20m', '140', '140 min', ' 2H 20 ']) expect(parseWeekAmount(text, true, true)).toBe(8400);
    expect(parseWeekAmount('2h', true, true)).toBe(7200);
    for (const text of ['', '0', '2:75', 'a lot', '-30', '1.5']) expect(parseWeekAmount(text, true, true)).toBeNull();
    expect(parseWeekAmount('14', false, true)).toBeCloseTo(14 * MILE);
    expect(parseWeekAmount('14.5 mi', false, true)).toBeCloseTo(14.5 * MILE);
    expect(parseWeekAmount('22 km', false, false)).toBe(22000);
    // A unit typed with the number wins over the one the page shows.
    expect(parseWeekAmount('22 km', false, true)).toBe(22000);
    expect(parseWeekAmount('14mi', false, false)).toBeCloseTo(14 * MILE);
    for (const text of ['', '0', '2:20', 'far']) expect(parseWeekAmount(text, false, false)).toBeNull();
  });
});
