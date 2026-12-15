import { describe, expect, it } from 'vitest';
import {
  amountText, applyingBuild, backToBuild, buildChoices, buildingOnFrom, buildOptions, buildValue, defaultBuild, EASY_LABEL, EVENT_LABEL,
  labelingEasyWeeks, labelingEventWeek, paceMiddle, paceTarget, parseAmount, peakWeek, previewing, readBuild, refilling, savedEasy, savedRoles,
  settingBuildValue, settingWeekPace, setupRule, toValues, usableBuild, weekAim, weekRoles, weeksToEvent,
  type BuildRule, type ToRule,
} from '../src/blockBuild';
import { weekHeadline, weekRunning } from '../src/blockLayers';
import { paceText } from '../src/runPlan';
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
const lift = workout('lift', 'KB Strength A', [slot({ id: 'swing' }), slot({ id: 'deadlift', order_index: 1, target_weight: 70 })]);
const intervals = workout('intervals', 'Run Intervals', [run('int', [
  { kind: 'warmup', duration_s: 600 }, { repeat: 4, steps: [{ kind: 'work', distance_m: 800 }, { kind: 'recovery', duration_s: 120 }] }, { kind: 'cooldown', duration_s: 600 },
])]);
const tempo = workout('tempo', 'Tempo Run', [run('tempo-slot', [{ kind: 'warmup', duration_s: 600 }, { kind: 'work', duration_s: 1200 }, { kind: 'cooldown', duration_s: 300 }])]);
const long = workout('long', 'Easy Longer Run', [run('long-slot', [{ kind: 'work', distance_m: Math.round(6 * MILE * 10) / 10 }])]);
const soccer = workout('soccer', 'Soccer');
const none = { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null };
const block = (weeks: number): ProgramBody => ({
  start: '2026-11-16', repeat: false, workout_ids: ['lift', 'intervals', 'tempo', 'long'],
  weeks: Array.from({ length: weeks }, () => ({ week: { ...none, tue: 'lift', wed: 'intervals', fri: 'tempo', sun: 'long' } })),
});
const headlines = (program: ProgramBody, entry: Workout) => program.weeks.map((_, index) => weekHeadline(entry, program, index, true));
const add = (target: Extract<BuildRule, { kind: 'add' }>['target'], amount: number): BuildRule => ({ kind: 'add', target, amount });

describe('how a block workout builds', () => {
  it('offers what each kind of workout can add, the likeliest first', () => {
    expect(buildOptions(lift, true).map((option) => option.target)).toEqual(['reps', 'load', 'sets']);
    expect(buildOptions(intervals, true).map((option) => option.target)).toEqual(['repeats']);
    expect(buildOptions(tempo, true)).toMatchObject([{ target: 'run_time', amount: 120 }]);
    expect(buildOptions(long, true)).toMatchObject([{ target: 'run_distance', unit: 'mi', amount: MILE / 2 }]);
    expect(buildOptions(long, false)).toMatchObject([{ target: 'run_distance', unit: 'km', amount: 500 }]);
    expect(buildOptions(soccer, true)).toEqual([]);
    expect(defaultBuild(lift, true)).toEqual(add('reps', 1));
    expect(defaultBuild(soccer, true)).toEqual({ kind: 'same' });
  });

  it('falls back to the same every week when a rule no longer fits the workout', () => {
    expect(usableBuild(lift, add('run_time', 120), true)).toEqual({ kind: 'same' });
    expect(usableBuild(lift, add('reps', 0), true)).toEqual({ kind: 'same' });
    expect(usableBuild(lift, { kind: 'manual' }, true)).toEqual({ kind: 'manual' });
    expect(usableBuild(tempo, undefined, true)).toEqual(add('run_time', 120));
  });

  it('fills every week from the first, with every 4th week easier', () => {
    const options = { easyEvery: 4 as const, miles: true };
    let program = applyingBuild(block(6), lift, add('reps', 1), options);
    program = applyingBuild(program, intervals, add('repeats', 1), options);
    program = applyingBuild(program, tempo, add('run_time', 120), options);
    program = applyingBuild(program, long, add('run_distance', MILE / 2), options);
    expect(headlines(program, lift)).toEqual(['3 × 8 @ 53 lb', '3 × 9 @ 53 lb', '3 × 10 @ 53 lb', '3 × 8 @ 53 lb', '3 × 11 @ 53 lb', '3 × 12 @ 53 lb']);
    expect(headlines(program, intervals)).toEqual(['4 × 800 m', '5 × 800 m', '6 × 800 m', '5 × 800 m', '7 × 800 m', '8 × 800 m']);
    expect(headlines(program, tempo)).toEqual(['20 min', '22 min', '24 min', '19 min', '26 min', '28 min']);
    expect(headlines(program, long)).toEqual(['6 mi', '6.5 mi', '7 mi', '5.5 mi', '7.5 mi', '8 mi']);
    // Every exercise of the lift grows, and the first week keeps the workout's own targets.
    expect(program.weeks[0]!.targets).toBeUndefined();
    expect(program.weeks[1]!.targets).toMatchObject({ swing: { target_reps: 9 }, deadlift: { target_reps: 9 } });
    // The run keeps its warm-up and cool-down around the part that grows.
    const steps = program.weeks[2]!.targets!['tempo-slot']!.run_steps!;
    expect(typeof steps === 'string' ? JSON.parse(steps) : steps).toEqual([{ kind: 'warmup', duration_s: 600 }, { kind: 'work', duration_s: 1440 }, { kind: 'cooldown', duration_s: 300 }]);
  });

  it('changes a running block from this week on and leaves earlier weeks alone', () => {
    const started = applyingBuild(block(6), lift, add('reps', 1), { easyEvery: null, miles: true });
    const changed = applyingBuild(started, lift, add('reps', 2), { easyEvery: null, from: 2, miles: true });
    expect(headlines(changed, lift)).toEqual(['3 × 8 @ 53 lb', '3 × 9 @ 53 lb', '3 × 10 @ 53 lb', '3 × 12 @ 53 lb', '3 × 14 @ 53 lb', '3 × 16 @ 53 lb']);
    const flat = applyingBuild(started, lift, { kind: 'same' }, { easyEvery: null, from: 2, miles: true });
    expect(headlines(flat, lift).slice(2)).toEqual(Array(4).fill('3 × 10 @ 53 lb'));
    expect(applyingBuild(started, lift, { kind: 'manual' }, { easyEvery: 4, miles: true })).toBe(started);
  });

  it('labels the easier weeks and never replaces a week’s own label', () => {
    const named = block(8);
    named.weeks[3] = { ...named.weeks[3]!, label: 'Race prep' };
    const labeled = labelingEasyWeeks(named, 4);
    expect(labeled.weeks.map((week) => week.label ?? null)).toEqual([null, null, null, 'Race prep', null, null, null, EASY_LABEL]);
    expect(labelingEasyWeeks(labeled, null).weeks.map((week) => week.label ?? null)).toEqual([null, null, null, 'Race prep', null, null, null, null]);
  });

  it('counts the weeks to an event so its week is the last', () => {
    expect(weeksToEvent('2026-11-16', '2026-11-18')).toBe(1);
    expect(weeksToEvent('2026-11-16', '2026-12-26')).toBe(6);
    expect(weeksToEvent('2026-11-16', '2026-12-28')).toBe(7);
    expect(weeksToEvent('2026-11-16', '2026-11-15')).toBeNull();
    expect(weeksToEvent('2026-11-16', '2028-01-01')).toBeNull();
    expect(weeksToEvent('2026-11-16', '')).toBeNull();
  });

  it('stops adding repeats where the run has no room for more steps', () => {
    // 18 repeats of ten steps with a warm-up and cool-down: 182 of 200 steps.
    const steps = Array.from({ length: 10 }, (_, index) => ({ kind: index % 2 ? 'recovery' : 'work', duration_s: 60 }));
    const big = workout('big', 'Long intervals', [run('big-slot', [{ kind: 'warmup', duration_s: 600 }, { repeat: 18, steps }, { kind: 'cooldown', duration_s: 600 }])]);
    const program = applyingBuild({ ...block(4), workout_ids: ['big'] }, big, add('repeats', 1), { easyEvery: null, miles: true });
    const repeats = program.weeks.map((week) => {
      const raw = week.targets?.['big-slot']?.run_steps;
      const items = raw ? JSON.parse(raw as string) as Array<{ repeat?: number }> : null;
      return items ? items[1]!.repeat : 18;
    });
    // 19 repeats is 192 steps; 20 would be 202, over what a run can hold.
    expect(repeats).toEqual([18, 19, 19, 19]);
  });

  it('keeps assistance when a bodyweight load builds', () => {
    // 40 lb of assistance is a load of -40: less of it each week, more in an easier week.
    const pull = workout('pull', 'Pull-ups', [slot({ id: 'pull-slot', exercise_id: 'ex_pullup', exercise_name: 'Pull-Up', exercise_modality: 'bw', target_weight: -40 })]);
    const program = applyingBuild({ ...block(6), workout_ids: ['pull'] }, pull, add('load', 5), { easyEvery: 4, miles: true });
    expect(program.weeks.map((week) => week.targets?.['pull-slot']?.target_weight ?? -40)).toEqual([-40, -35, -30, -35, -25, -20]);
    // Past bodyweight it becomes added load.
    const far = applyingBuild({ ...block(4), workout_ids: ['pull'] }, { ...pull, exercises: [{ ...pull.exercises[0]!, target_weight: -5 }] }, add('load', 5), { easyEvery: null, miles: true });
    expect(far.weeks.map((week) => week.targets?.['pull-slot']?.target_weight ?? -5)).toEqual([-5, 0, 5, 10]);
  });

  it('adds the same weight to exercises in pounds and in kilograms', () => {
    const mixed = workout('mixed', 'Mixed units', [
      slot({ id: 'press', target_weight: 100 }),
      slot({ id: 'squat', order_index: 1, target_weight: 50, target_weight_unit: 'kg' }),
    ]);
    expect(buildOptions(mixed, true).find((option) => option.target === 'load')).toMatchObject({ unit: 'lb', amount: 5 });
    const program = applyingBuild({ ...block(4), workout_ids: ['mixed'] }, mixed, add('load', 5), { easyEvery: null, miles: true });
    const loads = (id: string, own: number) => program.weeks.map((week) => week.targets?.[id]?.target_weight ?? own);
    expect(loads('press', 100)).toEqual([100, 105, 110, 115]);
    // 5 lb is about 2.3 kg, on the 2.5 kg steps a kilogram load moves in: never 5 kg a week.
    expect(loads('squat', 50)).toEqual([50, 52.5, 55, 57.5]);
    expect(program.weeks.every((week) => week.targets?.squat?.target_weight_unit === undefined)).toBe(true);
    // Read back, the weeks are one build from the first week's load to the last's.
    expect(readBuild(program, mixed, true)).toMatchObject({ rule: { kind: 'to', target: 'load', start: 100, finish: 115, shape: 'even' }, apart: [], follows: true });
  });

  describe('from a start to a finish', () => {
    const to = (target: ToRule['target'], start: number, finish: number, rest: Partial<ToRule> = {}): ToRule =>
      ({ kind: 'to', target, start, finish, shape: 'even', ...rest });
    const perMile = (text: string) => { const [m, sec] = text.split(':').map(Number); return (m! * 60 + sec!) * 1000 / MILE; };
    const paces = (program: ProgramBody, entry: Workout) => program.weeks.map((_, index) => {
      const aim = weekAim(program, index, entry);
      return aim?.type === 'pace' ? paceText(paceMiddle(aim), true) : null;
    });
    const eight = { easyEvery: 4 as const, eventWeek: true, miles: true };

    it('names each week: building, easier, or the lighter week of the event', () => {
      expect(weekRoles(8, 4, true)).toEqual(['build', 'build', 'build', 'easy', 'build', 'build', 'build', 'event']);
      expect(weekRoles(8, 4, false)).toEqual(['build', 'build', 'build', 'easy', 'build', 'build', 'build', 'easy']);
      expect(weekRoles(1, 4, true)).toEqual(['build']);
      // The week a rule fills from always builds.
      expect(weekRoles(8, 4, true, 3)).toEqual(['build', 'build', 'build', 'build', 'event']);
      expect(peakWeek(8, 4, true)).toBe(6);
      expect(peakWeek(6, null, false)).toBe(5);
    });

    it('steps evenly or holds for two weeks, reaching the finish in the last building week', () => {
      const whole = (value: number) => Math.round(value);
      const roles = weekRoles(8, 4, true);
      expect(toValues(20, 30, 'even', roles, whole, true)).toEqual([20, 22, 24, 19, 26, 28, 30, 18]);
      expect(toValues(20, 32, 'hold', roles, whole, true)).toEqual([20, 20, 26, 21, 26, 32, 32, 19]);
      expect(toValues(20, 30, 'hold', weekRoles(7, null, false), whole, true)).toEqual([20, 20, 23, 23, 27, 27, 30]);
      expect(toValues(20, 30, 'mine', roles, whole, true)).toEqual(Array(8).fill(20));
      // Without dips the lighter weeks repeat the week before; one week is the start.
      expect(toValues(20, 30, 'even', weekRoles(4, 4, false), whole, false)).toEqual([20, 25, 30, 30]);
      expect(toValues(20, 30, 'even', ['build'], whole, true)).toEqual([20]);
    });

    it('builds a run’s time and pace together, with pace held through the lighter weeks', () => {
      const rule = to('run_time', 1200, 1800, { aim: { type: 'pace', start: perMile('7:50'), finish: perMile('7:20') } });
      const program = applyingBuild(block(8), tempo, rule, eight);
      expect(headlines(program, tempo)).toEqual(['20 min', '22 min', '24 min', '19 min', '26 min', '28 min', '30 min', '18 min']);
      expect(paces(program, tempo)).toEqual(['7:50', '7:45', '7:40', '7:40', '7:30', '7:25', '7:20', '7:20']);
      // The warm-up and cool-down stay around the part that builds, and the pace is a range around the one typed.
      const steps = JSON.parse(program.weeks[6]!.targets!['tempo-slot']!.run_steps as string);
      expect(steps[0]).toEqual({ kind: 'warmup', duration_s: 600 });
      expect(steps[1]).toMatchObject({ kind: 'work', duration_s: 1800, target: { type: 'pace' } });
      expect([12, 13]).toContain(steps[1].target.slowest_s_per_km - steps[1].target.fastest_s_per_km);
      expect(steps[2]).toEqual({ kind: 'cooldown', duration_s: 300 });
    });

    it('reads a typed pace back to the second, per mile and per kilometer', () => {
      for (let seconds = 300; seconds <= 720; seconds += 1) {
        const text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
        const target = paceTarget(seconds * 1000 / MILE);
        expect(target.type === 'pace' && paceText(paceMiddle(target), true)).toBe(text);
        const metric = paceTarget(seconds);
        expect(metric.type === 'pace' && paceText(paceMiddle(metric), false)).toBe(text);
      }
    });

    it('starts where the member says, switches a run to distance, and keeps one heart rate range', () => {
      const rule = to('run_distance', 3 * MILE, 5 * MILE, { aim: { type: 'heart_rate', min: 140, max: 152 } });
      const program = applyingBuild(block(5), tempo, rule, { easyEvery: null, miles: true });
      expect(headlines(program, tempo)).toEqual(['3 mi', '3.5 mi', '4 mi', '4.5 mi', '5 mi']);
      expect(program.weeks.every((_, index) => {
        const aim = weekAim(program, index, tempo);
        return aim?.type === 'heart_rate' && aim.min_bpm === 140 && aim.max_bpm === 152;
      })).toBe(true);
      // No target takes the pace or heart rate off; no aim leaves the run's own.
      const plain = applyingBuild(program, tempo, { ...rule, aim: { type: 'none' } }, { easyEvery: null, miles: true });
      expect(weekAim(plain, 2, tempo)).toBeUndefined();
      const started = applyingBuild(block(4), tempo, to('run_time', 900, 1500), { easyEvery: null, miles: true });
      expect(headlines(started, tempo)).toEqual(['15 min', '18 min', '22 min', '25 min']);
    });

    it('builds every exercise of a lift by what its first one gains', () => {
      const program = applyingBuild(block(8), lift, to('reps', 8, 12), eight);
      expect(headlines(program, lift)).toEqual(['3 × 8 @ 53 lb', '3 × 9 @ 53 lb', '3 × 10 @ 53 lb', '3 × 8 @ 53 lb', '3 × 10 @ 53 lb', '3 × 11 @ 53 lb', '3 × 12 @ 53 lb', '3 × 7 @ 53 lb']);
      expect(program.weeks[6]!.targets).toMatchObject({ swing: { target_reps: 12 }, deadlift: { target_reps: 12 } });
      expect(program.weeks[0]!.targets).toBeUndefined();
      // A start the workout doesn't have is written into week 1, and the other exercises move by the same amount.
      const heavier = applyingBuild(block(3), lift, to('load', 60, 70), { easyEvery: null, miles: true });
      expect(heavier.weeks.map((week) => [week.targets?.swing?.target_weight, week.targets?.deadlift?.target_weight])).toEqual([[60, 75], [65, 80], [70, 85]]);
      // A level rule is the same every week: no dips, no targets.
      const level = applyingBuild(block(8), lift, to('reps', 8, 8), eight);
      expect(level.weeks.every((week) => week.targets === undefined)).toBe(true);
      // A superset shares its sets: both exercises take the start and the finish as typed, once.
      const paired = workout('paired', 'Superset', [slot({ id: 'row', group_id: 'g1' }), slot({ id: 'press', order_index: 1, group_id: 'g1' })]);
      const rounds = applyingBuild(block(3), paired, to('sets', 4, 6), { easyEvery: null, miles: true });
      expect(rounds.weeks.map((week) => [week.targets?.row?.target_sets, week.targets?.press?.target_sets])).toEqual([[4, 4], [5, 5], [6, 6]]);
      const repeats = applyingBuild(block(4), intervals, to('repeats', 4, 8), { easyEvery: null, miles: true });
      expect(headlines(repeats, intervals)).toEqual(['4 × 800 m', '5 × 800 m', '7 × 800 m', '8 × 800 m']);
    });

    it('builds on from a week changed by hand and leaves the weeks before it', () => {
      const rule = to('run_time', 1200, 1800, { aim: { type: 'pace', start: perMile('8:00'), finish: perMile('7:30') } });
      const options = { easyEvery: null, miles: true };
      let program = applyingBuild(block(6), tempo, rule, options);
      expect(headlines(program, tempo)).toEqual(['20 min', '22 min', '24 min', '26 min', '28 min', '30 min']);
      program = settingBuildValue(program, tempo, 'run_time', 2, 1500);
      program = settingWeekPace(program, tempo, 2, perMile('7:55'));
      expect(headlines(program, tempo)).toEqual(['20 min', '22 min', '25 min', '26 min', '28 min', '30 min']);
      const onward = applyingBuild(program, tempo, rule, { ...options, from: 2 });
      expect(headlines(onward, tempo)).toEqual(['20 min', '22 min', '25 min', '27 min', '28 min', '30 min']);
      expect(paces(onward, tempo)).toEqual(['8:00', '7:55', '7:55', '7:45', '7:40', '7:30']);
      expect(buildValue(onward, 2, tempo, 'run_time')).toBe(1500);
      // A lift's other exercises move with the first when one week is set by hand.
      const lifted = settingBuildValue(applyingBuild(block(4), lift, to('reps', 8, 11), options), lift, 'reps', 1, 12);
      expect(lifted.weeks[1]!.targets).toMatchObject({ swing: { target_reps: 12 }, deadlift: { target_reps: 12 } });
    });

    it('shows a start and a finish for every rule, and falls back when one no longer fits', () => {
      // A new program builds by about half again, in the steps an "add" rule would take.
      expect(setupRule(lift, undefined, true, 6)).toEqual(to('reps', 8, 12));
      expect(setupRule(tempo, undefined, true, 6)).toEqual(to('run_time', 1200, 1800));
      expect(setupRule(tempo, undefined, true, 2)).toEqual(to('run_time', 1200, 1320));
      expect(setupRule(soccer, undefined, true, 6)).toEqual({ kind: 'same' });
      // Older rules read as a start and a finish.
      expect(setupRule(lift, { kind: 'same' }, true, 6)).toEqual(to('reps', 8, 8));
      expect(setupRule(lift, { kind: 'manual' }, true, 6)).toEqual(to('reps', 8, 8, { shape: 'mine' }));
      expect(setupRule(lift, { kind: 'add', target: 'load', amount: 5 }, true, 6)).toEqual(to('load', 53, 78));
      const own = to('run_distance', 3 * MILE, 5 * MILE, { shape: 'hold' });
      expect(setupRule(tempo, own, true, 6)).toEqual(own);
      expect(usableBuild(lift, to('run_time', 1200, 1800), true)).toEqual({ kind: 'same' });
      expect(usableBuild(lift, to('reps', 8, 0), true)).toEqual({ kind: 'same' });
      expect(usableBuild(lift, to('reps', 8, 12, { aim: { type: 'none' } }), true)).toEqual(to('reps', 8, 12));
      expect(usableBuild(tempo, { ...own, aim: { type: 'pace', start: 10, finish: 300 } }, true)).toEqual({ kind: 'same' });
      expect(buildChoices(tempo, true).map((option) => option.target)).toEqual(['run_time', 'run_distance']);
      expect(buildChoices(long, true).map((option) => option.target)).toEqual(['run_distance', 'run_time']);
      expect(buildChoices(intervals, true).map((option) => option.target)).toEqual(['repeats']);
    });

    it('reads typed amounts in the unit shown', () => {
      const [minutes, distance] = buildChoices(tempo, true);
      expect(parseAmount(minutes!, '22.5')).toBe(1350);
      expect(amountText(minutes!, 1350)).toBe('22.5');
      expect(parseAmount(distance!, '3')).toBeCloseTo(3 * MILE, 6);
      expect(parseAmount(minutes!, '0')).toBeNull();
      expect(parseAmount(minutes!, '400')).toBeNull();
      expect(parseAmount(minutes!, 'soon')).toBeNull();
      const [reps, load] = buildOptions(lift, true);
      expect(parseAmount(reps!, '10')).toBe(10);
      expect(parseAmount(reps!, '9.5')).toBeNull();
      // Only a bodyweight exercise or a hold takes a load below zero (assistance).
      expect(parseAmount(load!, '-20')).toBeNull();
      expect(parseAmount(load!, '0')).toBe(0);
      const pullups = workout('pull', 'Pull-ups', [slot({ id: 'pullup', exercise_modality: 'bw', target_weight: -40 })]);
      const assisted = buildOptions(pullups, true).find((option) => option.target === 'load')!;
      expect(parseAmount(assisted, '-20')).toBe(-20);
      expect(usableBuild(pullups, to('load', -40, -10), true)).toEqual(to('load', -40, -10));
      expect(usableBuild(lift, to('load', 53, -10), true)).toEqual({ kind: 'same' });
      expect(settingBuildValue(block(3), lift, 'load', 1, -10)).toEqual(block(3));
      expect(settingBuildValue(block(3), pullups, 'load', 1, -30).weeks[1]!.targets!.pullup!.target_weight).toBe(-30);
      // A hold in seconds is whole seconds, as a week keeps it.
      const seconds = { target: 'time' as const, name: 'seconds', unit: 'sec', scale: 1, amount: 5, counted: false };
      expect(parseAmount(seconds, '12.5')).toBe(13);
      expect(parseAmount(seconds, '0.4')).toBeNull();
    });

    describe('read back from a saved program', () => {
      const named = (program: ProgramBody) => labelingEventWeek(labelingEasyWeeks(program, 4), true);
      const tempoRule = to('run_time', 1200, 1800, { aim: { type: 'pace', start: perMile('7:50'), finish: perMile('7:20') } });
      const saved = () => {
        let program = named(block(8));
        program = applyingBuild(program, tempo, tempoRule, eight);
        program = applyingBuild(program, lift, to('reps', 8, 12), eight);
        return program;
      };

      it('names the weeks from their labels', () => {
        expect(savedRoles(saved())).toEqual(weekRoles(8, 4, true));
        expect(savedRoles(block(3))).toEqual(['build', 'build', 'build']);
        expect(savedEasy(saved())).toBe(4);
        expect(savedEasy(block(8))).toBeNull();
        expect(savedEasy(labelingEasyWeeks(block(10), 5))).toBe(5);
        // Only the weeks still ahead count, so a program past its last easier week reads as none.
        expect(savedEasy(saved(), 3)).toBeNull();
        expect(savedEasy(labelingEasyWeeks(block(12), 4), 5)).toBe(4);
      });

      it('reads each workout as this week to the peak week, with the shape that filled it', () => {
        const program = saved();
        const read = readBuild(program, tempo, true)!;
        expect(read).toMatchObject({ from: 0, peak: 6, apart: [], follows: true });
        expect(read.rule).toMatchObject({ kind: 'to', target: 'run_time', start: 1200, finish: 1800, shape: 'even' });
        expect(read.rule.aim?.type === 'pace' && [paceText(read.rule.aim.start, true), paceText(read.rule.aim.finish, true)]).toEqual(['7:50', '7:20']);
        expect(readBuild(program, lift, true)).toMatchObject({ rule: to('reps', 8, 12), peak: 6, apart: [] });
        // In week 3 the start is what week 3 asks for, and nothing stands apart.
        const later = readBuild(program, tempo, true, 2)!;
        expect(later).toMatchObject({ from: 2, peak: 6, apart: [], follows: true });
        expect(later.rule).toMatchObject({ start: 1440, finish: 1800 });
        expect(later.rule.aim?.type === 'pace' && paceText(later.rule.aim.start, true)).toBe('7:40');
        // Held, then stepped up reads as that.
        const held = applyingBuild(named(block(8)), tempo, { ...tempoRule, shape: 'hold' }, eight);
        expect(readBuild(held, tempo, true)).toMatchObject({ rule: { shape: 'hold' }, apart: [] });
        expect(readBuild(held, tempo, true, 4)).toMatchObject({ rule: { shape: 'hold', start: buildValue(held, 4, tempo, 'run_time') }, apart: [] });
        // Nothing to build reads as nothing; a level workout as level.
        expect(readBuild(program, soccer, true)).toBeNull();
        expect(readBuild(program, intervals, true)).toMatchObject({ rule: { target: 'repeats', start: 4, finish: 4, aim: { type: 'none' } }, apart: [] });
        expect(readBuild(program, long, true)).toMatchObject({ rule: { target: 'run_distance' }, apart: [] });
        // A run a week switched to distance is read by distance.
        const byDistance = applyingBuild(named(block(8)), tempo, to('run_distance', 3 * MILE, 5 * MILE), eight);
        expect(readBuild(byDistance, tempo, true)).toMatchObject({ rule: { target: 'run_distance', start: 3 * MILE, finish: 5 * MILE }, apart: [] });
        expect(readBuild(byDistance, tempo, true, 2)).toMatchObject({ apart: [] });
      });

      it('marks the weeks set apart, and stops calling it a build when most are', () => {
        const one = settingBuildValue(saved(), tempo, 'run_time', 4, 2400);
        expect(readBuild(one, tempo, true)).toMatchObject({ rule: { start: 1200, finish: 1800 }, apart: [4], follows: true });
        // This week changed by hand is where the row now starts.
        expect(readBuild(one, tempo, true, 4)).toMatchObject({ rule: { start: 2400, finish: 1800 }, apart: [4], follows: true });
        // A pace a few seconds off the line is set apart too; a wider range around the same pace is not.
        const faster = settingWeekPace(saved(), tempo, 2, perMile('7:33'));
        expect(readBuild(faster, tempo, true)!.apart).toEqual([2]);
        let wavy = saved();
        for (const [index, seconds] of [[1, 900], [2, 2100], [4, 1000], [5, 2500]] as const) wavy = settingBuildValue(wavy, tempo, 'run_time', index, seconds);
        const read = readBuild(wavy, tempo, true)!;
        expect(read.follows).toBe(false);
        expect(read.rule).toMatchObject({ start: 1200, finish: 1800 });
        // The last week alone has nothing to follow.
        expect(readBuild(wavy, tempo, true, 7)).toMatchObject({ from: 7, peak: 7, apart: [], follows: true });
        // A week set apart goes back to what the build fills it with; nothing else moves.
        const days = { ...one, weeks: one.weeks.map((week, index) => (index === 4 ? { ...week, week: { ...week.week, sat: 'tempo' }, label: 'Camp' } : week)) };
        const back = backToBuild(days, tempo, true, 0, 4);
        expect(headlines(back, tempo)).toEqual(headlines(saved(), tempo));
        expect(back.weeks[4]).toMatchObject({ week: { sat: 'tempo' }, label: 'Camp' });
        expect(headlines(back, lift)).toEqual(headlines(saved(), lift));
        expect(backToBuild(days, tempo, true, 0, 5)).toBe(days);
      });

      it('reads a workout by the number that builds, whatever one week changed beside it', () => {
        // A load that climbs with level reps: this week's reps changed by hand is one week apart, not a new build.
        const loaded = applyingBuild(named(block(8)), lift, to('load', 55, 75), eight);
        const loads = (program: ProgramBody) => program.weeks.map((week) => week.targets?.swing?.target_weight ?? 53);
        const reps = (program: ProgramBody) => program.weeks.map((week) => week.targets?.swing?.target_reps ?? 10);
        const changed = settingBuildValue(loaded, lift, 'reps', 2, 14);
        const read = readBuild(changed, lift, true, 2)!;
        expect(read).toMatchObject({ rule: { target: 'load', start: loads(loaded)[2], finish: 75 }, apart: [2], follows: true });
        expect(backToBuild(changed, lift, true, 2, 2)).toEqual(loaded);
        // Built on from that week, the load still climbs to its finish and the reps typed carry on.
        const onward = buildingOnFrom(changed, lift, 2, true);
        expect(loads(onward)).toEqual([55, 60, 65, 50, 70, 70, 75, 45]);
        expect(reps(onward).slice(2)).toEqual([14, 14, 14, 14, 14, 14]);
        expect(reps(onward).slice(0, 2)).toEqual(reps(loaded).slice(0, 2));
        // A workout whose weeks are all level still reads by its first number.
        expect(readBuild(named(block(8)), lift, true, 2)).toMatchObject({ rule: { target: 'reps' }, apart: [] });
      });

      it('refills from this week on, keeps the weeks before, and reads the same back in the weeks after', () => {
        const program = saved();
        const longer = to('run_time', 1500, 2400, { aim: { type: 'pace', start: perMile('7:45'), finish: perMile('7:00') } });
        const refilled = refilling(program, tempo, longer, 2, true);
        expect(headlines(refilled, tempo)).toEqual(['20 min', '22 min', '25 min', '20 min', '30 min', '35 min', '40 min', '24 min']);
        expect(paces(refilled, tempo)).toEqual(['7:50', '7:45', '7:45', '7:45', '7:30', '7:15', '7:00', '7:00']);
        expect(refilled.weeks.slice(0, 2)).toEqual(program.weeks.slice(0, 2));
        // The other workouts and every week's days and label are as they were.
        expect(headlines(refilled, lift)).toEqual(headlines(program, lift));
        expect(refilled.weeks.map((week) => [week.week, week.label])).toEqual(program.weeks.map((week) => [week.week, week.label]));
        // Read in the week it was refilled, and in each week after, nothing stands apart.
        for (const week of [2, 3, 4, 5, 6]) expect(readBuild(refilled, tempo, true, week)).toMatchObject({ apart: [], follows: true });
        expect(readBuild(refilled, tempo, true, 2)!.rule).toMatchObject({ start: 1500, finish: 2400 });
        // Refilled with what was read, a program stays as it is.
        const read = readBuild(program, lift, true, 2)!;
        expect(refilling(program, lift, read.rule, 2, true, read)).toBe(program);
        // Only what was changed is refilled: a new pace leaves each week's minutes, a new length each week's pace.
        const tempoRead = readBuild(program, tempo, true, 1)!;
        const aim = tempoRead.rule.aim as Extract<ToRule['aim'], { type: 'pace' }>;
        const quicker = refilling(program, tempo, { ...tempoRead.rule, aim: { ...aim, finish: perMile('7:00') } }, 1, true, tempoRead);
        expect(headlines(quicker, tempo)).toEqual(headlines(program, tempo));
        expect(paces(quicker, tempo)).toEqual(['7:50', '7:45', '7:35', '7:35', '7:20', '7:10', '7:00', '7:00']);
        const further = refilling(program, tempo, { ...tempoRead.rule, finish: 2400 }, 1, true, tempoRead);
        expect(paces(further, tempo)).toEqual(paces(program, tempo));
        expect(headlines(further, tempo)).toEqual(['20 min', '22 min', '27 min', '22 min', '31 min', '36 min', '40 min', '24 min']);
        // A lift's first exercise takes the start as typed in a later week, and the others move with it.
        const heavier = refilling(program, lift, to('load', 60, 70), 4, true);
        expect(heavier.weeks.map((week) => week.targets?.swing?.target_weight ?? 53)).toEqual([53, 53, 53, 53, 60, 65, 70, 40]);
        expect(heavier.weeks[4]!.targets).toMatchObject({ swing: { target_weight: 60 }, deadlift: { target_weight: 75 } });
      });

      it('builds the later weeks on from one changed by hand, up to the same finish', () => {
        let program = settingBuildValue(saved(), tempo, 'run_time', 2, 1620);
        program = settingWeekPace(program, tempo, 2, perMile('7:35'));
        const onward = buildingOnFrom(program, tempo, 2, true);
        expect(headlines(onward, tempo)).toEqual(['20 min', '22 min', '27 min', '22 min', '28 min', '29 min', '30 min', '18 min']);
        expect(paces(onward, tempo)).toEqual(['7:50', '7:45', '7:35', '7:35', '7:30', '7:25', '7:20', '7:20']);
        expect(readBuild(onward, tempo, true, 2)).toMatchObject({ apart: [] });
        // The last week has no weeks after it.
        expect(buildingOnFrom(program, tempo, 7, true)).toEqual(program);
        expect(buildingOnFrom(program, soccer, 2, true)).toBe(program);
      });
    });

    it('names the event week and adds up a week’s running', () => {
      const labeled = labelingEventWeek(labelingEasyWeeks(block(8), 4), true);
      expect(labeled.weeks.map((week) => week.label ?? null)).toEqual([null, null, null, EASY_LABEL, null, null, null, EVENT_LABEL]);
      expect(labelingEventWeek(labeled, false).weeks[7]!.label).toBeUndefined();
      const preview = previewing(tempo, to('run_time', 1200, 1800), 3, { easyEvery: null, miles: true });
      expect(headlines(preview, tempo)).toEqual(['20 min', '25 min', '30 min']);
      // Tempo run on Friday: its warm-up, the part that builds and its cool-down.
      const timed: ProgramBody = { ...block(3), weeks: preview.weeks.map((week) => ({ ...week, week: { ...none, fri: 'tempo', mon: 'tempo' } })) };
      expect(weekRunning(timed, 2, [tempo])).toEqual({ kind: 'time', seconds: 2 * (600 + 1800 + 300) });
      expect(weekRunning(block(3), 0, [lift, intervals, tempo, long])).toBeNull();
      expect(weekRunning({ ...block(2), weeks: block(2).weeks.map(() => ({ week: { ...none, sun: 'long' } })) }, 0, [long]))
        .toMatchObject({ kind: 'distance' });
    });
  });
});
