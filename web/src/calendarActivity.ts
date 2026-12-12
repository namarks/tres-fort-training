import { isRunOnlyWorkout, itemType, type CalendarCell, type Workout } from './model';

export const ACTIVITY_ICON_LABELS = {
  run: 'Run', ride: 'Ride', strength: 'Strength', core: 'Core', soccer: 'Soccer', squash: 'Squash', other: 'Activity',
} as const;
export type ActivityIconKind = keyof typeof ACTIVITY_ICON_LABELS;

/** Display hints for named activities; never used to change a workout's stored type. */
function namedIcon(name: string): ActivityIconKind {
  const patterns: Array<[ActivityIconKind, RegExp]> = [
    ['soccer', /\bsoccer\b/i], ['squash', /\bsquash\b/i],
    ['core', /\b(core|abs|abdominals?)\b/i],
    ['ride', /\b(ride|cycling|bike)\b/i], ['run', /\b(run|running|jog)\b/i],
    ['strength', /\b(strength|lifting|weights|kettlebell|dumbbell|kb)\b/i],
  ];
  return patterns.find(([, pattern]) => pattern.test(name))?.[0] ?? 'other';
}

/** Exercise content takes precedence over a workout's editable name. */
export function workoutIcon(workout: Workout | undefined): ActivityIconKind {
  if (!workout) return 'other';
  if (isRunOnlyWorkout(workout)) return 'run';
  if (!workout.exercises.length) return namedIcon(workout.name);
  const working = workout.exercises.filter(slot => !slot.is_warmup);
  const slots = working.length ? working : workout.exercises;
  if (slots.every(slot => slot.exercise_muscle === 'core')) return 'core';
  if (slots.some(slot => ['barbell', 'dumbbell', 'machine', 'kettlebell', 'band', 'bw'].includes(slot.exercise_modality))) return 'strength';
  return 'other';
}

/** A recorded sport wins over an activity title (e.g. a ride called "Run errands"). */
export function calendarItemIcon(item: CalendarCell['items'][number], sports: Map<string, string>): ActivityIconKind {
  const type = itemType(item, sports).toLowerCase();
  if (Object.hasOwn(ACTIVITY_ICON_LABELS, type)) return type as ActivityIconKind;
  return type === 'activity' ? namedIcon(item.title ?? '') : 'other';
}
