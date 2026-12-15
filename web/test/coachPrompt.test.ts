import { describe, expect, it } from 'vitest';
import { askPrompt, clockText, COACH_ASKS, coachSave, coachSeen, coachSeenKey, draftPrompt, longDate, markCoachSeen, savedWhen } from '../src/coachPrompt';
import { eventDraft } from '../src/event';
import type { Slot, Workout } from '../src/model';
import { isNewBlockDraft, MAX_COACH_WORDS, newBlockDraft, setupBlockRequest, type NewBlockDraft } from '../src/programmingDrafts';
import type { WeeklySchedule } from '../../src/types';

const base: Workout = { id: 'w1', plan_id: 'p1', name: 'KB Strength A', day_label: null, order_index: 0, notes: null, tags: null, archived_at: null, created_at: 0, updated_at: 0, exercises: [] };
const swing = { id: 'swing', workout_id: 'w1', exercise_id: 'ex_kb_swing', order_index: 0, target_sets: 3, target_reps: 8, target_reps_max: null,
  target_rpe: null, rest_seconds: 60, target_weight: 53, target_weight_unit: 'lb', target_duration_s: null, progression: null, run_steps: null,
  cues: null, is_warmup: 0, created_at: 0, updated_at: 0, exercise_name: 'Kettlebell Swing', exercise_unit: 'lb', exercise_muscle: 'legs',
  exercise_modality: 'kettlebell', exercise_laterality: 'bilateral', exercise_load_mode: 'total', exercise_demo_slug: null } as Slot;
const lift: Workout = { ...base, exercises: [swing] };
const run: Workout = { ...base, id: 'run', name: 'Easy run', exercises: [{ ...swing, id: 'run-slot', workout_id: 'run', exercise_id: 'ex_outdoor_run',
  exercise_name: 'Outdoor Run', exercise_modality: 'cardio', target_sets: 1, target_reps: 1, target_weight: null,
  run_steps: JSON.stringify([{ kind: 'work', duration_s: 1800 }]) } as Slot] };
const soccer: Workout = { ...base, id: 'soccer', name: 'Soccer' };
const core: Workout = { ...base, id: 'core', name: 'Core' };
const all = [lift, run, soccer, core];
const usual: WeeklySchedule = { version: 1, week: { mon: 'soccer', tue: 'w1', wed: null, thu: 'core', fri: 'core', sat: null, sun: null } };
const MILE = 1609.344;

function draft(patch: Partial<NewBlockDraft> = {}): NewBlockDraft {
  return {
    ...newBlockDraft(usual, all, '2026-12-14'), step: 2, purpose: 'event',
    event: { ...eventDraft(null, true), name: 'Winter 5K', date: '2027-02-06', distanceChoice: '5K', goal: '22:30' },
    rows: [{ id: 'run', days: ['mon', 'wed'] }, { id: 'w1', days: ['fri'] }],
    builds: {
      run: { kind: 'to', target: 'run_time', start: 1800, finish: 2700, shape: 'even', aim: { type: 'pace', start: 555 / (MILE / 1000), finish: 525 / (MILE / 1000) } },
      w1: { kind: 'to', target: 'reps', start: 8, finish: 12, shape: 'even' },
    },
    ...patch,
  };
}

describe('the prompt for a program still being set up', () => {
  it('carries the goal, the dates, each workout from its start to its finish, what repeats beside it, and how to save', () => {
    const text = draftPrompt(draft(), all, true, '  Three runs a week.\nKeep Monday soccer where it is. ')!;
    expect(text.split('\n')[0]).toBe('Build me a training program in Très Fort.');
    expect(text).toContain('Goal: Winter 5K (5K) on Sat, Feb 6, 2027. Goal time 22:30.');
    expect(text).toContain('Length: 8 weeks, from Mon, Dec 14, 2026 (2026-12-14) to Sun, Feb 7, 2027.');
    expect(text).toContain('What I want, in my words:\n"Three runs a week. Keep Monday soccer where it is."');
    expect(text).toContain('- Easy run, Mon and Wed: 30 min at 9:15 /mi in week 1, building to 45 min at 8:45 /mi by week 7.');
    expect(text).toMatch(/- KB Strength A, Fri: 3 × 8 .*53 lb in week 1, building to 3 × 12 .*53 lb by week 7\./);
    expect(text).toContain('- An easier week every 4th week, about 80% of the week before. The week of the event is lighter, about 60% of the peak.');
    // What stays in the repeating week is named so it is left alone; the program's own workouts are not in it.
    expect(text).toContain('Leave these alone. They repeat every week beside the program: Soccer (Mon), Core (Thu and Fri).');
    expect(text).toContain('2. If my plan does not have this event yet, save it with set_race.');
    expect(text).toContain('3. Save one program with set_program, starting 2026-12-14, with one entry per week. List only the program\'s own workouts in workout_ids');
    expect(text).toContain('Label an easier week "Easier week" and the week of the event "Event week".');
    expect(text).toContain('5. Then tell me what you saved, week by week.');
    // The prompt is the page's own words: no ids, and nothing that isn't on the page.
    for (const id of ['run-slot', 'swing', 'p1']) expect(text).not.toContain(id);
  });

  it('follows the choices as they change, and says what is still open', () => {
    const weeks = draft({ purpose: 'weeks', weeks: '6', name: 'Spring build', easy: null });
    const text = draftPrompt(weeks, all, true, '')!;
    expect(text).not.toContain('Goal:');
    expect(text).not.toContain('in my words');
    expect(text).not.toContain('set_race');
    expect(text).toContain('Length: 6 weeks, from Mon, Dec 14, 2026 (2026-12-14) to Sun, Jan 24, 2027.');
    expect(text).toContain('Name: Spring build');
    expect(text).toContain('building to 45 min at 8:45 /mi by week 6.');
    expect(text).toContain('- No easier weeks.');
    expect(text).toContain('2. Save one program with set_program');
    // Kilometers, a workout held level, one the member sets week by week, and one with no days yet.
    const metric = draftPrompt(draft({ rows: [{ id: 'run', days: [] }, { id: 'w1', days: ['fri'] }],
      builds: { run: { kind: 'to', target: 'run_time', start: 1800, finish: 1800, shape: 'even' }, w1: { kind: 'to', target: 'reps', start: 8, finish: 12, shape: 'mine' } } }), all, false, '')!;
    expect(metric).toContain('- Easy run, no days picked yet: 30 min every week.');
    expect(metric).toMatch(/- KB Strength A, Fri: 3 × 8 .* in week 1\. I have not set the other weeks\./);
    const level = draftPrompt(draft({ builds: { run: { kind: 'to', target: 'run_time', start: 1800, finish: 1800, shape: 'even' }, w1: { kind: 'to', target: 'reps', start: 8, finish: 12, shape: 'mine' } } }), all, false, '')!;
    expect(level).toContain('- Easy run, Mon and Wed: 30 min every week.');
    expect(level).toMatch(/- KB Strength A, Fri: 3 × 8 .* in week 1\. I have not set the other weeks\./);
    expect(level).not.toContain('easier week every');
    // Nothing in the program yet, and nothing before the first step is done.
    expect(draftPrompt(draft({ rows: [] }), all, true, '')).toContain('I have not put any workouts in the program yet.');
    expect(draftPrompt(draft({ event: { ...eventDraft(null, true), name: 'Winter 5K', date: '' } }), all, true, '')).toBeNull();
    expect(draftPrompt(draft({ purpose: 'weeks', weeks: '' }), all, true, '')).toBeNull();
  });

  it('says the one build the workouts share, and which workout has a target of its own', () => {
    const tempo: Workout = { ...run, id: 'tempo', name: 'Tempo run', exercises: [{ ...run.exercises[0]!, id: 'tempo-slot', workout_id: 'tempo',
      run_steps: JSON.stringify([{ kind: 'warmup', duration_s: 600 }, { kind: 'work', duration_s: 1200 }, { kind: 'cooldown', duration_s: 300 }]) } as Slot] };
    const rows = [{ id: 'run', days: ['mon', 'wed'] as const }, { id: 'tempo', days: ['fri'] as const }, { id: 'w1', days: ['fri'] as const }];
    // Nothing typed for any workout: the program builds its running by two fifths and its lift stays as written.
    const shared = draft({ rows: rows.map((row) => ({ id: row.id, days: [...row.days] })), builds: {} });
    const text = draftPrompt(shared, [...all, tempo], true, '')!;
    expect(text).toContain('- Overall, the running in the program builds from 1h 35 a week to 2h 13 by week 7. Each workout takes its share of that, unless I gave it a target of its own.');
    expect(text).toContain('- Easy run, Mon and Wed: 30 min in week 1, building to 44 min by week 7.');
    expect(text).toContain('- Tempo run, Fri: 20 min in week 1, building to 30 min by week 7.');
    expect(text).toMatch(/- KB Strength A, Fri: 3 × 8 .*53 lb every week\./);
    // The tempo run with a target of its own says so, and the easy runs make up the rest of the week.
    const own = draftPrompt({ ...shared, builds: { tempo: { kind: 'to', target: 'run_time', start: 1200, finish: 2400, shape: 'even' } } }, [...all, tempo], true, '')!;
    expect(own).toContain('- Tempo run, Fri: 20 min in week 1, building to 40 min by week 7 (a target I set for this workout).');
    expect(own).toContain('- Easy run, Mon and Wed: 30 min in week 1, building to 39 min by week 7.');
    expect(own).toContain('- Overall, the running in the program builds from 1h 35 a week to 2h 13 by week 7.');
    // Held level, the program has no overall build to say.
    expect(draftPrompt({ ...shared, overall: { running: { ratio: 1 } } }, [...all, tempo], true, '')).not.toContain('Overall');
  });

  it('lists every week of a workout the member changed by hand', () => {
    const changed = draft({ edits: [{ kind: 'value', workout: 'run', week: 2, target: 'run_time', amount: 2400, onward: false }] });
    expect(setupBlockRequest(changed, all, true)).not.toBeNull();
    const text = draftPrompt(changed, all, true, '')!;
    expect(text).toMatch(/I changed some weeks by hand\. Week by week: W1 30 min at 9:15 \/mi; W2 .*; W3 40 min at .*; W8 /);
    expect(text.match(/I changed some weeks by hand/g)).toHaveLength(1);
  });

  it('says the days of a week moved or taken off by hand', () => {
    const moved = draft({ edits: [{ kind: 'days', workout: 'run', week: 2, days: ['mon', 'thu'] }, { kind: 'days', workout: 'run', week: 4, days: [] },
      { kind: 'days', workout: 'w1', week: 1, days: ['sat'] }] });
    const text = draftPrompt(moved, all, true, '')!;
    expect(text).toMatch(/- Easy run, Mon and Wed: .*\n  I changed some weeks by hand\. Week by week: W1 30 min at 9:15 \/mi; W2 33 min at [^;]*; W3 on Mon and Thu, 36 min at [^;]*; W4 [^;]*; W5 not on; W6 /);
    expect(text).toMatch(/- KB Strength A, Fri: .*\n  I changed some weeks by hand\. Week by week: W1 3 × 8 [^;]*; W2 on Sat, 3 × 9 [^;]*; W3 3 × 10 /);
  });

  it('keeps how each workout builds while another has no days yet', () => {
    const open = draft({ rows: [{ id: 'run', days: [] }, { id: 'w1', days: ['fri'] }],
      edits: [{ kind: 'value', workout: 'w1', week: 1, target: 'reps', amount: 10, onward: false }, { kind: 'value', workout: 'run', week: 2, target: 'run_time', amount: 2400, onward: false }] });
    expect(setupBlockRequest(open, all, true)).toBeNull();
    const text = draftPrompt(open, all, true, '')!;
    // The run can't be placed yet, but its start, finish and pace are still said.
    expect(text).toContain('- Easy run, no days picked yet: 30 min at 9:15 /mi in week 1, building to 45 min at 8:45 /mi by week 7.');
    expect(text).toContain('  I changed some of its weeks by hand too. They are not listed here, so ask me for them.');
    // The lift keeps its build and its week changed by hand.
    expect(text).toMatch(/- KB Strength A, Fri: 3 × 8 .* in week 1, building to 3 × 12 .* by week 7\.\n  I changed some weeks by hand\. Week by week: W1 3 × 8 [^;]*; W2 3 × 10 /);
    expect(text).toContain('- An easier week every 4th week');
    // With no workout placed at all, each still reads from its own rule.
    const none = draftPrompt(draft({ rows: [{ id: 'run', days: [] }, { id: 'w1', days: [] }] }), all, true, '')!;
    expect(none).toContain('- Easy run, no days picked yet: 30 min at 9:15 /mi in week 1, building to 45 min at 8:45 /mi by week 7.');
    expect(none).toMatch(/- KB Strength A, no days picked yet: 3 × 8 .* in week 1, building to 3 × 12 /);
  });

  it('keeps the member’s words and when they copied with the draft, checked like the rest of it', () => {
    const kept = draft({ coach: { open: true, words: 'Three runs a week.', copiedAt: 1765843740000 } });
    expect(isNewBlockDraft(kept)).toBe(true);
    expect(isNewBlockDraft(draft({ coach: { open: false, words: '' } }))).toBe(true);
    expect(isNewBlockDraft({ ...kept, coach: { open: 'yes', words: '' } })).toBe(false);
    expect(isNewBlockDraft({ ...kept, coach: { open: true, words: 'x'.repeat(MAX_COACH_WORDS + 1) } })).toBe(false);
    expect(isNewBlockDraft({ ...kept, coach: { open: true, words: '', copiedAt: 'now' } })).toBe(false);
    expect(isNewBlockDraft({ ...kept, coach: [] })).toBe(false);
    // The coach card changes nothing the program is built from.
    expect(setupBlockRequest(kept, all, true)).toEqual(setupBlockRequest(draft(), all, true));
  });
});

describe('the prompt for a saved program', () => {
  const program = setupBlockRequest(draft(), all, true)!;
  it('names the program, where the member is in it, and asks for only that change', () => {
    const text = askPrompt(program, all, 2, COACH_ASKS[0]);
    expect(text.split('\n')[0]).toBe('Change my training program in Très Fort.');
    expect(text).toContain('The program: Winter 5K, 8 weeks from Mon, Dec 14, 2026 to Sun, Feb 7, 2027. It is week 3 of 8 now, the week of Mon, Dec 28, 2026.');
    expect(text).toContain('Its workouts: Easy run (Mon and Wed), KB Strength A (Fri).');
    expect(text).toContain('What I want:\n"Make next week lighter."');
    expect(text).toContain('2. Change only what I asked for.');
    expect(text).toContain('3. Save with set_program, sending the whole program back with your change in it.');
  });
  it('reads before it starts, without a name, with days that differ, and with nothing typed yet', () => {
    const moved = { ...program, name: undefined, weeks: program.weeks.map((week, index) => (index === 1 ? { ...week, week: { ...week.week, fri: null, sat: 'w1' } } : week)) };
    const text = askPrompt(moved, all, null, '  ');
    expect(text).toContain('The program: 8 weeks from Mon, Dec 14, 2026 to Sun, Feb 7, 2027.\n');
    expect(text).toContain('KB Strength A (days differ by week)');
    expect(text).toContain('(Ask me what I want changed.)');
  });
});

describe('a program an AI app saved', () => {
  const item = (version: number, actor: string, operation: string) => ({ version, actor, operation, created_at: version * 1000 });
  it('is the newest write to the program, when an AI app made it', () => {
    expect(coachSave([item(9, 'web', 'update_workout'), item(8, 'mcp', 'set_program'), item(7, 'web', 'set_program')])).toEqual({ version: 8, at: 8000 });
    expect(coachSave([item(8, 'mcp', 'build_program')])).toEqual({ version: 8, at: 8000 });
    // A change the member made after it, on any device, makes the program theirs again.
    expect(coachSave([item(9, 'web', 'set_program'), item(8, 'mcp', 'set_program')])).toBeNull();
    expect(coachSave([item(9, 'ios', 'set_program'), item(8, 'mcp', 'set_program')])).toBeNull();
    expect(coachSave([item(9, 'web', 'restore_plan'), item(8, 'mcp', 'set_program')])).toBeNull();
    expect(coachSave([item(9, 'mcp', 'update_plan'), item(8, 'mcp', 'set_program')])).toBeNull();
    expect(coachSave([item(9, 'mcp', 'set_schedule'), item(8, 'web', 'set_program')])).toBeNull();
    expect(coachSave([])).toBeNull();
  });
  it('says when in the member’s own time', () => {
    const at = new Date(2026, 11, 15, 16, 12).getTime();
    expect(clockText(at)).toBe('4:12 PM');
    expect(clockText(new Date(2026, 11, 15, 0, 5).getTime())).toBe('12:05 AM');
    expect(clockText(new Date(2026, 11, 15, 12, 0).getTime())).toBe('12:00 PM');
    expect(savedWhen(at, new Date(2026, 11, 15, 18, 0).getTime())).toBe('today at 4:12 PM');
    expect(savedWhen(at, new Date(2026, 11, 16, 0, 30).getTime())).toBe('yesterday at 4:12 PM');
    expect(savedWhen(at, new Date(2027, 0, 1, 9, 0).getTime())).toBe('on Tue, Dec 15 at 4:12 PM');
    expect(longDate('2026-12-14')).toBe('Mon, Dec 14, 2026');
  });
  it('remembers the save the member said looks good, per account and plan', () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    expect(coachSeen(storage, 'a1', 'p1')).toBe(0);
    markCoachSeen(storage, 'a1', 'p1', 8);
    expect(coachSeen(storage, 'a1', 'p1')).toBe(8);
    expect(coachSeen(storage, 'a2', 'p1')).toBe(0);
    expect(coachSeen(storage, 'a1', 'p2')).toBe(0);
    values.set(coachSeenKey('a1', 'p1'), 'not a number');
    expect(coachSeen(storage, 'a1', 'p1')).toBe(0);
    // Without storage the note simply shows again.
    expect(coachSeen(null, 'a1', 'p1')).toBe(0);
    expect(() => markCoachSeen({ getItem: () => null, setItem: () => { throw new Error('full'); } }, 'a1', 'p1', 8)).not.toThrow();
  });
});
