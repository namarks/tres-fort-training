import { describe, expect, it } from 'vitest';
import { calendarItemIcon, workoutIcon } from '../src/calendarActivity';
import type { CalendarCell, Slot, Workout } from '../src/model';

function workout(name: string, exercises: Partial<Slot>[] = []): Workout {
  return { name, exercises } as Workout;
}

describe('calendar activity symbols', () => {
  it('recognizes the approved named activities without matching fragments of unrelated words', () => {
    for (const [name, expected] of [
      ['Zone 3 run', 'run'], ['60 min ride', 'ride'], ['KB Strength A', 'strength'],
      ['Evening core', 'core'], ['Soccer', 'soccer'], ['Squash 2', 'squash'],
      ['Recovery', 'other'], ['Score practice', 'other'], ['Runway', 'other'], ['Swim', 'other'],
    ]) expect(workoutIcon(workout(name))).toBe(expected);
  });

  it('uses exercise content for renamed runs and core routines, and keeps mixed lifting distinct', () => {
    expect(workoutIcon(workout('Tuesday intervals', [{ exercise_id: 'ex_outdoor_run' }]))).toBe('run');
    expect(workoutIcon(workout('Ten minutes', [
      { exercise_muscle: 'back', exercise_modality: 'timed', is_warmup: 1 },
      { exercise_muscle: 'core', exercise_modality: 'timed' },
      { exercise_muscle: 'core', exercise_modality: 'bw' },
    ]))).toBe('core');
    expect(workoutIcon(workout('Strength + core', [
      { exercise_muscle: 'legs', exercise_modality: 'barbell' },
      { exercise_muscle: 'core', exercise_modality: 'timed' },
    ]))).toBe('strength');
    for (const modality of ['barbell', 'dumbbell', 'machine', 'kettlebell', 'band', 'bw']) {
      expect(workoutIcon(workout('Workout A', [{ exercise_muscle: 'chest', exercise_modality: modality }]))).toBe('strength');
    }
    expect(workoutIcon(workout('Stretching', [{ exercise_muscle: 'hips', exercise_modality: 'timed' }]))).toBe('other');
    expect(workoutIcon(undefined)).toBe('other');
  });

  it('prioritizes recorded sports and coarse kinds over misleading activity titles', () => {
    const item = { id: 'activity', title: 'Run errands', kind: 'ride', completed: true } as CalendarCell['items'][number];
    expect(calendarItemIcon(item, new Map())).toBe('ride');
    expect(calendarItemIcon({ ...item, kind: 'other' }, new Map([['activity', 'Soccer']]))).toBe('soccer');
    expect(calendarItemIcon({ ...item, kind: 'other' }, new Map([['activity', 'Swim']]))).toBe('other');
    expect(calendarItemIcon({ ...item, title: 'Squash', kind: 'other' }, new Map())).toBe('squash');
    expect(calendarItemIcon({ ...item, kind: 'run', completed: false }, new Map([['activity', 'Soccer']]))).toBe('run');
  });
});
