import { describe, expect, it } from 'vitest';
import { EditorDraftStore, type DraftStorage } from '../src/editorDrafts';
import {
  detailsDocument, isNewBlockDraft, isWorkoutDetailsDraft, newBlockDraft, newBlockRequest, newWorkoutDetailsDraft, NEW_BLOCK_DOCUMENT, setupBlockRequest, setupEasy,
  setupEventWeek, setupOverall, setupPeak, setupRows, setupStance, setupWeeks, withoutWeekEdits, withWeekEdit, workoutDetailsRequest, type WeekEdit,
} from '../src/programmingDrafts';
import { eventDraft } from '../src/event';
import type { Slot } from '../src/model';
import type { Workout } from '../src/model';
import type { WeeklySchedule } from '../../src/types';
const workout: Workout = { id: 'w1', plan_id: 'p1', name: 'Upper', day_label: null, order_index: 0, notes: 'Old notes', tags: '["gym"]', archived_at: null, created_at: 0, updated_at: 0, exercises: [] };
const STEADY = [53, 58, 63, 48, 68, 43], LEVEL = [8, 8, 9, 7, 9, 10];
const week: WeeklySchedule = { version: 1, week: { mon: 'w1', tue: null, wed: null, thu: null, fri: null, sat: null, sun: null }, extras: { tue: ['w1'] } };
const scope = { accountId: 'a1', planId: 'p1', documentId: NEW_BLOCK_DOCUMENT };
function disk(): DraftStorage {
  const values = new Map<string, string>();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); } };
}

describe('new block and workout metadata drafts', () => {
  it('retains incomplete new-block input and frozen reviewed week across reload and account/document boundaries', () => {
    const storage = disk(), store = new EditorDraftStore(() => storage, () => 'new-block');
    const draft = { ...newBlockDraft(week, [workout], '2026-11-16'), name: 'My build', weeks: '', repeat: true };
    const saved = store.write(scope, null, draft, 5);
    expect(new EditorDraftStore(() => storage).read(scope, isNewBlockDraft)).toEqual(saved);
    expect(newBlockRequest(draft)).toBeNull();
    expect(store.read({ ...scope, accountId: 'a2' }, isNewBlockDraft)).toBeNull();
    expect(store.read({ ...scope, planId: 'p2' }, isNewBlockDraft)).toBeNull();
    expect(store.read({ ...scope, documentId: 'block' }, isNewBlockDraft)).toBeNull();
    // The block is built from the week reviewed when the draft began, and
    // holds only the workouts ticked for it.
    week.week.mon = null;
    expect(newBlockRequest({ ...draft, weeks: '3' })).toBeNull();
    const request = newBlockRequest({ ...draft, weeks: '3', picked: ['w1'] });
    expect(request?.weeks).toHaveLength(3);
    expect(request?.weeks[0]?.week).toMatchObject({ mon: 'w1', tue: 'w1', wed: null });
    expect(request?.workout_ids).toEqual(['w1']);
    week.week.mon = 'w1';
  });
  it('starts a block from ticked and added workouts only, without archived ones', () => {
    const core: Workout = { ...workout, id: 'core', name: 'Core' };
    const run: Workout = { ...workout, id: 'run', name: 'Tempo run' };
    const usual: WeeklySchedule = { version: 1, week: { mon: 'w1', tue: null, wed: null, thu: null, fri: null, sat: null, sun: null }, extras: { mon: ['core'] } };
    const draft = { ...newBlockDraft(usual, [workout, core, run], '2026-11-16'), picked: ['w1'], added: [{ id: 'run', day: 'fri' as const }] };
    expect(draft.weeks).toBe('6');
    const request = newBlockRequest(draft, [workout, core, run]);
    expect(request?.weeks).toHaveLength(6);
    expect(request?.weeks[0]).toEqual({ week: { mon: 'w1', tue: null, wed: null, thu: null, fri: 'run', sat: null, sun: null } });
    expect(request?.workout_ids).toEqual(['w1', 'run']);
    expect(newBlockRequest(draft, [core, run])?.workout_ids).toEqual(['run']);
    expect(newBlockRequest({ ...draft, added: [] }, [core, run])).toBeNull();
  });
  it('rejects invalid creation inputs and corrupt stored structure without clamping', () => {
    const draft = newBlockDraft(week, [workout], '2026-11-16');
    expect(isNewBlockDraft(draft)).toBe(true);
    const ticked = { ...draft, picked: ['w1'] };
    expect(newBlockRequest(ticked)).not.toBeNull();
    for (const weeks of ['', '0', '-1', '2.5', '53', '1e1']) expect(newBlockRequest({ ...ticked, weeks })).toBeNull();
    expect(newBlockRequest({ ...ticked, start: 'not-a-date' })).toBeNull();
    expect(isNewBlockDraft({ ...draft, picked: [1] })).toBe(false);
    expect(isNewBlockDraft({ ...draft, added: [{ id: 'w1', day: 'someday' }] })).toBe(false);
    expect(isNewBlockDraft({ ...draft, source: { ...draft.source, weeks: [] } })).toBe(false);
    expect(isNewBlockDraft({ ...draft, repeat: 'yes' })).toBe(false);
  });
  it('builds the guided setup’s block: weeks to the event, each workout’s rule, and the easier weeks', () => {
    const swing = { id: 'swing', workout_id: 'w1', exercise_id: 'ex_kb_swing', order_index: 0, target_sets: 3, target_reps: 8, target_reps_max: null,
      target_rpe: null, rest_seconds: 60, target_weight: 53, target_weight_unit: 'lb', target_duration_s: null, progression: null, run_steps: null,
      cues: null, is_warmup: 0, created_at: 0, updated_at: 0, exercise_name: 'Kettlebell Swing', exercise_unit: 'lb', exercise_muscle: 'legs',
      exercise_modality: 'kettlebell', exercise_laterality: 'bilateral', exercise_load_mode: 'total', exercise_demo_slug: null } as Slot;
    const lift: Workout = { ...workout, exercises: [swing] };
    const soccer: Workout = { ...workout, id: 'soccer', name: 'Soccer' };
    const usual: WeeklySchedule = { version: 1, week: { mon: 'soccer', tue: 'w1', wed: null, thu: null, fri: null, sat: null, sun: null } };
    const base = { ...newBlockDraft(usual, [lift, soccer], '2026-11-16'), picked: ['w1'] };
    const event = { ...eventDraft(null, true), name: 'Turkey Trot', date: '2026-12-26' };
    const toEvent = { ...base, step: 3 as const, purpose: 'event' as const, event };
    expect(isNewBlockDraft(toEvent)).toBe(true);
    expect(setupWeeks(toEvent)).toBe(6);
    expect(setupEasy(toEvent, 6)).toBe(4);
    expect(setupEasy({ ...toEvent, easy: null }, 6)).toBeNull();
    expect(setupEasy(toEvent, 3)).toBeNull();
    const body = setupBlockRequest(toEvent, [lift, soccer], true)!;
    expect(body.name).toBe('Turkey Trot');
    expect(body.workout_ids).toEqual(['w1']);
    expect(body.weeks).toHaveLength(6);
    // A new program with no running takes a step of the workout's own reps every other week, with week 4 easier and
    // the event's week lighter, both labeled.
    expect(setupEventWeek(toEvent, 6)).toBe(true);
    expect(setupPeak(toEvent, 6)).toBe(4);
    expect(setupStance(toEvent, 'w1')).toBe('shared');
    expect(setupOverall(toEvent, [lift, soccer])).toEqual({ running: { ratio: 1.4 }, lifting: 'slow' });
    expect(body.weeks.map(entry => entry.targets?.swing?.target_reps ?? 8)).toEqual([8, 8, 9, 7, 9, 5]);
    expect(body.weeks.map(entry => entry.label ?? null)).toEqual([null, null, null, 'Easier week', null, 'Event week']);
    // The program's own choice for its lifts: a step every week, or as written.
    const steady = setupBlockRequest({ ...toEvent, overall: { lifting: 'steady' } }, [lift, soccer], true)!;
    expect(steady.weeks.map(entry => entry.targets?.swing?.target_weight ?? 53)).toEqual(STEADY);
    const written = setupBlockRequest({ ...toEvent, overall: { lifting: 'same' } }, [lift, soccer], true)!;
    expect(written.weeks.every(entry => entry.targets === undefined)).toBe(true);
    // A workout can stay as written while the program builds, or keep a target of its own.
    const apart = setupBlockRequest({ ...toEvent, stances: { w1: 'same' } }, [lift, soccer], true)!;
    expect(apart.weeks.every(entry => entry.targets === undefined)).toBe(true);
    const own = { ...toEvent, builds: { w1: { kind: 'to' as const, target: 'reps' as const, start: 8, finish: 12, shape: 'even' as const } } };
    expect(setupStance(own, 'w1')).toBe('own');
    expect(setupBlockRequest(own, [lift, soccer], true)!.weeks.map(entry => entry.targets?.swing?.target_reps ?? 8)).toEqual([8, 9, 11, 9, 12, 7]);
    // A rule kept in the draft is not used once the workout follows the program again.
    expect(setupStance({ ...own, stances: { w1: 'shared' } }, 'w1')).toBe('shared');
    expect(setupBlockRequest({ ...own, stances: { w1: 'shared' } }, [lift, soccer], true)).toEqual(body);
    // The event's week can be like the others, and a program with no event has none.
    const level = setupBlockRequest({ ...toEvent, eventWeek: 'same' }, [lift, soccer], true)!;
    expect(level.weeks.map(entry => entry.targets?.swing?.target_reps ?? 8)).toEqual(LEVEL);
    expect(level.weeks.map(entry => entry.label ?? null)).toEqual([null, null, null, 'Easier week', null, null]);
    expect(setupEventWeek({ ...toEvent, purpose: 'weeks' }, 6)).toBe(false);
    expect(setupEventWeek(toEvent, 2)).toBe(false);
    // A chosen rule replaces the default; the same every week writes no targets or labels.
    const flat = setupBlockRequest({ ...toEvent, builds: { w1: { kind: 'same' } } }, [lift, soccer], true)!;
    expect(flat.weeks.every(entry => entry.targets === undefined && entry.label === undefined)).toBe(true);
    const load = setupBlockRequest({ ...toEvent, easy: null, eventWeek: 'same', builds: { w1: { kind: 'add', target: 'load', amount: 5 } } }, [lift, soccer], true)!;
    expect(load.weeks.map(entry => entry.targets?.swing?.target_weight ?? 53)).toEqual([53, 58, 63, 68, 73, 78]);
    // A set number of weeks ignores the event; an unfinished step saves nothing.
    expect(setupBlockRequest({ ...toEvent, purpose: 'weeks', weeks: '3' }, [lift, soccer], true)?.weeks).toHaveLength(3);
    expect(setupBlockRequest({ ...toEvent, event: { ...event, date: '2026-11-01' } }, [lift, soccer], true)).toBeNull();
    expect(setupBlockRequest({ ...toEvent, picked: [] }, [lift, soccer], true)).toBeNull();
    // Stored setup choices are checked like the rest of the draft.
    expect(isNewBlockDraft({ ...toEvent, step: 4 })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, purpose: 'race' })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, builds: { w1: { kind: 'add', target: 'speed', amount: 1 } } })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, easy: 2 })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, eventWeek: 'heavier' })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, overall: { running: { ratio: 1.2 }, lifting: 'steady' }, stances: { w1: 'own' } })).toBe(true);
    expect(isNewBlockDraft({ ...toEvent, overall: { running: { kind: 'time', peak: 8400 } } })).toBe(true);
    expect(isNewBlockDraft({ ...toEvent, overall: { running: { ratio: 0 } } })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, overall: { running: { ratio: 40 } } })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, overall: { running: { kind: 'pace', peak: 300 } } })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, overall: { lifting: 'fast' } })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, stances: { w1: 'together' } })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, stances: ['own'] })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, builds: { w1: { kind: 'to', target: 'reps', start: 8, finish: 12, shape: 'even' } } })).toBe(true);
    expect(isNewBlockDraft({ ...toEvent, builds: { w1: { kind: 'to', target: 'reps', start: 8, finish: 12, shape: 'steep' } } })).toBe(false);
    expect(isNewBlockDraft({ ...toEvent, builds: { w1: { kind: 'to', target: 'reps', start: 8, finish: Number.NaN, shape: 'even' } } })).toBe(false);
  });
  it('places each workout on its own days, and lays weeks changed by hand over what the rules fill', () => {
    const swing = { id: 'swing', workout_id: 'w1', exercise_id: 'ex_kb_swing', order_index: 0, target_sets: 3, target_reps: 8, target_reps_max: null,
      target_rpe: null, rest_seconds: 60, target_weight: 53, target_weight_unit: 'lb', target_duration_s: null, progression: null, run_steps: null,
      cues: null, is_warmup: 0, created_at: 0, updated_at: 0, exercise_name: 'Kettlebell Swing', exercise_unit: 'lb', exercise_muscle: 'legs',
      exercise_modality: 'kettlebell', exercise_laterality: 'bilateral', exercise_load_mode: 'total', exercise_demo_slug: null } as Slot;
    const lift: Workout = { ...workout, exercises: [swing] };
    const run: Workout = { ...workout, id: 'run', name: 'Easy run', exercises: [{ ...swing, id: 'run-slot', workout_id: 'run', exercise_id: 'ex_outdoor_run',
      exercise_name: 'Outdoor Run', exercise_modality: 'cardio', target_sets: 1, target_reps: 1, target_weight: null,
      run_steps: JSON.stringify([{ kind: 'work', duration_s: 1800 }]) } as Slot] };
    const soccer: Workout = { ...workout, id: 'soccer', name: 'Soccer' };
    const all = [lift, run, soccer];
    const usual: WeeklySchedule = { version: 1, week: { mon: 'soccer', tue: 'w1', wed: null, thu: null, fri: null, sat: null, sun: null } };
    const older = { ...newBlockDraft(usual, all, '2026-11-16'), weeks: '6', easy: null, picked: ['w1'], added: [{ id: 'run', day: 'fri' as const }, { id: 'run', day: 'mon' as const }] };
    // A draft from before rows reads as its ticked and added workouts on their days.
    expect(setupRows(older, all)).toEqual([{ id: 'w1', days: ['tue'] }, { id: 'run', days: ['mon', 'fri'] }]);
    expect(setupRows(older, [run, soccer])).toEqual([{ id: 'run', days: ['mon', 'fri'] }]);
    const draft = { ...older, rows: [{ id: 'run', days: ['mon', 'wed', 'fri'] as const }, { id: 'w1', days: ['thu'] as const }].map(row => ({ ...row, days: [...row.days] })),
      builds: { run: { kind: 'to' as const, target: 'run_time' as const, start: 1800, finish: 2700, shape: 'even' as const } } };
    expect(isNewBlockDraft(draft)).toBe(true);
    const body = setupBlockRequest(draft, all, true)!;
    expect(body.workout_ids).toEqual(['run', 'w1']);
    expect(body.weeks[0]!.week).toEqual({ mon: 'run', tue: null, wed: 'run', thu: 'w1', fri: 'run', sat: null, sun: null });
    const minutes = (program: typeof body) => program.weeks.map(entry => {
      const raw = entry.targets?.['run-slot']?.run_steps;
      return (raw ? JSON.parse(raw as string)[0].duration_s : 1800) / 60;
    });
    expect(minutes(body)).toEqual([30, 33, 36, 39, 42, 45]);
    // A workout with no day yet, or a day with no room, saves nothing.
    expect(setupBlockRequest({ ...draft, rows: [{ id: 'run', days: [] }] }, all, true)).toBeNull();
    // One week set by hand, then a later one the weeks after build on from, then a week's own days.
    let edits: WeekEdit[] = withWeekEdit(undefined, { kind: 'value', workout: 'run', week: 1, target: 'run_time', amount: 2100, onward: false });
    expect(minutes(setupBlockRequest({ ...draft, edits }, all, true)!)).toEqual([30, 35, 36, 39, 42, 45]);
    edits = withWeekEdit(edits, { kind: 'value', workout: 'run', week: 3, target: 'run_time', amount: 2400, onward: true });
    expect(minutes(setupBlockRequest({ ...draft, edits }, all, true)!)).toEqual([30, 35, 36, 40, 43, 45]);
    edits = withWeekEdit(edits, { kind: 'days', workout: 'run', week: 2, days: ['sat'] });
    const moved = setupBlockRequest({ ...draft, edits }, all, true)!;
    expect(moved.weeks[2]!.week).toEqual({ mon: null, tue: null, wed: null, thu: 'w1', fri: null, sat: 'run', sun: null });
    expect(moved.weeks[1]!.week.mon).toBe('run');
    // A second change to the same week replaces the first; the plan's own weeks are still there without the changes.
    edits = withWeekEdit(edits, { kind: 'value', workout: 'run', week: 1, target: 'run_time', amount: 2040, onward: false });
    expect(edits).toHaveLength(3);
    expect(minutes(setupBlockRequest({ ...draft, edits }, all, true)!)).toEqual([30, 34, 36, 40, 43, 45]);
    expect(minutes(setupBlockRequest({ ...draft, edits }, all, true, { edits: false })!)).toEqual([30, 33, 36, 39, 42, 45]);
    expect(withoutWeekEdits(edits, 'run', 1)).toHaveLength(2);
    // A week changed on its own keeps what was typed when an earlier week is rebuilt after it, and can be changed again.
    let pinned: WeekEdit[] = withWeekEdit(undefined, { kind: 'value', workout: 'run', week: 4, target: 'run_time', amount: 3000, onward: false });
    pinned = withWeekEdit(pinned, { kind: 'value', workout: 'run', week: 2, target: 'run_time', amount: 2400, onward: true });
    expect(minutes(setupBlockRequest({ ...draft, edits: pinned }, all, true)!)).toEqual([30, 33, 40, 42, 50, 45]);
    pinned = withWeekEdit(pinned, { kind: 'value', workout: 'run', week: 4, target: 'run_time', amount: 3300, onward: false });
    expect(minutes(setupBlockRequest({ ...draft, edits: pinned }, all, true)!)).toEqual([30, 33, 40, 42, 55, 45]);
    // A stored change a week can't hold is left out, and the program is still there.
    const broken: WeekEdit[] = [{ kind: 'value', workout: 'w1', week: 1, target: 'reps', amount: 8.5, onward: false }];
    expect(setupBlockRequest({ ...draft, edits: [...broken, ...pinned] }, all, true)).toEqual(setupBlockRequest({ ...draft, edits: pinned }, all, true));
    expect(setupBlockRequest({ ...draft, edits: [{ ...broken[0]!, amount: 9 }] }, all, true)!.weeks[1]!.targets!.swing!.target_reps).toBe(9);
    // The first week changed, with the weeks after building on from it, keeps the change.
    const fromFirst: WeekEdit[] = [{ kind: 'value', workout: 'run', week: 0, target: 'run_time', amount: 2100, onward: true }];
    expect(minutes(setupBlockRequest({ ...draft, edits: fromFirst }, all, true)!)).toEqual([35, 37, 39, 41, 43, 45]);
    // A workout held level carries a change on to every week after, never back to the old amount.
    const level = { ...draft, builds: { run: { ...draft.builds.run, finish: 1800, aim: { type: 'pace' as const, start: 330, finish: 330 } } } };
    const carried: WeekEdit[] = [{ kind: 'value', workout: 'run', week: 2, target: 'run_time', amount: 2400, pace: 317, onward: true }];
    const held = setupBlockRequest({ ...level, edits: carried }, all, true)!;
    expect(minutes(held)).toEqual([30, 30, 40, 40, 40, 40]);
    expect(held.weeks.map(entry => {
      const target = JSON.parse(entry.targets!['run-slot']!.run_steps as string)[0].target;
      return (target.fastest_s_per_km + target.slowest_s_per_km) / 2;
    })).toEqual([330, 330, 317, 317, 317, 317]);
    expect(held.weeks.some(entry => entry.label)).toBe(false);
    expect(minutes(setupBlockRequest({ ...level, edits: fromFirst }, all, true)!)).toEqual([35, 35, 35, 35, 35, 35]);
    // Changes past the end of a shorter program, for a workout that left it, or for something it no longer builds are left out.
    expect(minutes(setupBlockRequest({ ...draft, weeks: '3', edits }, all, true)!)).toEqual([30, 34, 45]);
    expect(setupBlockRequest({ ...draft, rows: [{ id: 'w1', days: ['thu'] }], edits }, all, true)!.workout_ids).toEqual(['w1']);
    const byDistance = { ...draft.builds.run, target: 'run_distance' as const, start: 5000, finish: 8000 };
    expect(setupBlockRequest({ ...draft, builds: { run: byDistance }, edits }, all, true)!.weeks[1]!.targets!['run-slot']!.run_steps).toContain('distance_m');
    expect(isNewBlockDraft({ ...draft, edits })).toBe(true);
    expect(isNewBlockDraft({ ...draft, edits: [{ kind: 'value', workout: 'run', week: 1, target: 'run_time', onward: false }] })).toBe(false);
    expect(isNewBlockDraft({ ...draft, edits: [{ kind: 'days', workout: 'run', week: 60, days: ['mon'] }] })).toBe(false);
    expect(isNewBlockDraft({ ...draft, rows: [{ id: 'run', days: ['mon', 'mon'] }] })).toBe(false);
  });
  it('keeps later new-block edits when an older request is acknowledged', () => {
    const storage = disk(), store = new EditorDraftStore(() => storage, () => 'new-block');
    const first = store.write(scope, null, newBlockDraft(week, [workout], '2026-11-16'), 5);
    const next = store.write(scope, first, { ...first.value, name: 'Still editing' }, 5);
    expect(store.clear(scope, first)).toBe(false);
    expect(store.read(scope, isNewBlockDraft)).toEqual(next);
    expect(store.clear(scope, next)).toBe(true);
  });
  it('retains metadata baselines and raw proposals, and validates explicit clears', () => {
    const storage = disk(), store = new EditorDraftStore(() => storage, () => 'metadata');
    const metadataScope = { ...scope, documentId: detailsDocument(workout.id) };
    const initial = newWorkoutDetailsDraft(workout);
    const changed = { ...initial, draft: { name: ' New upper ', tags: 'travel, quick', notes: '  ' } };
    const saved = store.write(metadataScope, null, changed, 9);
    expect(new EditorDraftStore(() => storage).read(metadataScope, isWorkoutDetailsDraft)).toEqual(saved);
    expect(initial.saved.notes).toBe('Old notes');
    expect(workoutDetailsRequest(changed.draft)).toEqual({ fields: { name: 'New upper', tags: ['travel', 'quick'], notes: null } });
    expect(workoutDetailsRequest({ ...changed.draft, name: ' ' })).toHaveProperty('error');
    expect(isWorkoutDetailsDraft({ ...changed, draft: { ...changed.draft, tags: [] } })).toBe(false);
    expect(store.read({ ...metadataScope, documentId: detailsDocument('w2') }, isWorkoutDetailsDraft)).toBeNull();
    const newer = store.write(metadataScope, saved, { ...changed, draft: { ...changed.draft, notes: 'Newer notes' } }, 9);
    expect(store.clear(metadataScope, saved)).toBe(false);
    expect(store.read(metadataScope, isWorkoutDetailsDraft)).toEqual(newer);
  });
});
