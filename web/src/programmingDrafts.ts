import { newBlock, type ProgramBody } from './blocks';
import { isBlockDraft } from './blockDrafts';
import { climbs,
  applyingBuild, EASY_CHOICES, isToRule, labelingEasyWeeks, labelingEventWeek, peakWeek, settingBuildValue, settingWeekPace, setupRule,
  weekRoles, weeksToEvent, type BuildRule, type BuildTarget, type EasyEvery, type ToRule,
} from './blockBuild';
import { MAX_DAY_WORKOUTS, newLayeredBlock, placingInWeek, suggestedBlockWorkouts } from './blockLayers';
import { buildsAsRun, DEFAULT_RUNNING, isOverallBuild, isStance, sharedRules, type LiftBuild, type OverallBuild, type Stance } from './sharedBuild';
import { dayEntries } from '../../src/programLayers';
import type { EventDraft } from './event';
import { parseTags, tagsOf } from './editing';
import { WEEKDAYS, type Weekday, type WeeklySchedule } from '../../src/types';
import type { Workout } from './model';

export const NEW_BLOCK_DOCUMENT = 'creation:block';
export const detailsDocument = (workoutId: string) => `workout:${workoutId}:details`;
export interface NewBlockDraft {
  name: string; start: string; weeks: string; repeat: boolean;
  /** The reviewed usual week, frozen until the member explicitly reviews a newer plan. */
  source: ProgramBody;
  workoutNames: Record<string, string>;
  /** Workouts of the usual week the block takes as its own; the rest stay every week. */
  picked?: string[];
  /** Workouts the block adds that the usual week doesn't hold. */
  added?: { id: string; day: Weekday }[];
  /** The guided setup (docs/plans/web-app P2): which of its three steps is open. */
  step?: 1 | 2 | 3;
  /** An event's date sets the block's length, or the member types the weeks. */
  purpose?: 'event' | 'weeks';
  /** The event as typed; saved with the block when the purpose is an event. */
  event?: EventDraft;
  /** Workout id → how it builds; a workout without one gets its default. */
  builds?: Record<string, BuildRule>;
  /** Every Nth week easier, null for none; left out, the block's default. */
  easy?: EasyEvery;
  /** The program's workouts with the weekdays each is on. Once set, it
   * replaces `picked` and `added`, which an older draft still carries. */
  rows?: SetupRow[];
  /** Whether the week of the event is a lighter one; left out, it is when
   * the program is long enough to have one. */
  eventWeek?: 'lighter' | 'same';
  /** Weeks changed by hand on the last step, laid over what the rules fill. */
  edits?: WeekEdit[];
  /** The coach handoff on the build step: whether its card is open, what
   * the member typed for their AI app, and when the prompt was copied. */
  coach?: CoachHandoff;
  /** How much the whole program builds; left out, its default. */
  overall?: OverallBuild;
  /** Workout id → how it takes part. Left out, a workout with a rule of its
   * own in `builds` keeps it, and any other follows the program. */
  stances?: Record<string, Stance>;
}
export interface CoachHandoff { open: boolean; words: string; copiedAt?: number }
/** The longest "in my words" a draft keeps. */
export const MAX_COACH_WORDS = 1500;
/** One workout of a new program and the weekdays it is on every week. */
export interface SetupRow { id: string; days: Weekday[] }
/** One week of one workout changed by hand: what it builds or its pace
 * (`onward`: the weeks after build on from it), or the days it is on. */
export type WeekEdit =
  | { kind: 'value'; workout: string; week: number; target: BuildTarget; amount?: number; pace?: number; onward: boolean }
  | { kind: 'days'; workout: string; week: number; days: Weekday[] };
export function newBlockDraft(schedule: WeeklySchedule | null | undefined, workouts: Workout[], start: string): NewBlockDraft {
  const source = newBlock(schedule, workouts, { start, weeks: 1, repeat: false });
  return { name: '', start, weeks: '6', repeat: false, source,
    workoutNames: Object.fromEntries(workouts.map(workout => [workout.id, workout.name])),
    picked: suggestedBlockWorkouts(source.weeks[0]!, workouts), added: [] };
}
export function isNewBlockDraft(value: unknown): value is NewBlockDraft {
  if (!value || typeof value !== 'object') return false;
  const d = value as NewBlockDraft;
  return typeof d.name === 'string' && typeof d.start === 'string' && typeof d.weeks === 'string' && typeof d.repeat === 'boolean'
    && isBlockDraft({ programId: 'creation', saved: d.source, draft: d.source, identities: {} }) && d.source.weeks.length === 1
    && !!d.workoutNames && typeof d.workoutNames === 'object' && !Array.isArray(d.workoutNames)
    && Object.values(d.workoutNames).every(name => typeof name === 'string')
    && (d.picked === undefined || (Array.isArray(d.picked) && d.picked.every(id => typeof id === 'string')))
    && (d.added === undefined || (Array.isArray(d.added) && d.added.every(entry => !!entry && typeof entry === 'object'
      && typeof entry.id === 'string' && (WEEKDAYS as readonly string[]).includes(entry.day))))
    && (d.step === undefined || d.step === 1 || d.step === 2 || d.step === 3)
    && (d.purpose === undefined || d.purpose === 'event' || d.purpose === 'weeks')
    && (d.event === undefined || isEventDraft(d.event))
    && (d.builds === undefined || (!!d.builds && typeof d.builds === 'object' && !Array.isArray(d.builds)
      && Object.values(d.builds).every(isBuildRule)))
    && (d.easy === undefined || (EASY_CHOICES as readonly unknown[]).includes(d.easy))
    && (d.rows === undefined || (Array.isArray(d.rows) && d.rows.every(row => !!row && typeof row === 'object'
      && typeof row.id === 'string' && isDays(row.days))))
    && (d.eventWeek === undefined || d.eventWeek === 'lighter' || d.eventWeek === 'same')
    && (d.edits === undefined || (Array.isArray(d.edits) && d.edits.length <= MAX_WEEK_EDITS && d.edits.every(isWeekEdit)))
    && (d.coach === undefined || isCoachHandoff(d.coach))
    && (d.overall === undefined || isOverallBuild(d.overall))
    && (d.stances === undefined || (!!d.stances && typeof d.stances === 'object' && !Array.isArray(d.stances)
      && Object.values(d.stances).every(isStance)));
}
function isCoachHandoff(value: unknown): value is CoachHandoff {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const coach = value as Record<string, unknown>;
  return typeof coach.open === 'boolean' && typeof coach.words === 'string' && coach.words.length <= MAX_COACH_WORDS
    && (coach.copiedAt === undefined || (typeof coach.copiedAt === 'number' && Number.isFinite(coach.copiedAt) && coach.copiedAt > 0));
}
/** More hand changes than any program holds: 52 weeks of every workout. */
const MAX_WEEK_EDITS = 2000;
const isDays = (value: unknown): value is Weekday[] => Array.isArray(value)
  && value.every((day, index) => (WEEKDAYS as readonly unknown[]).includes(day) && value.indexOf(day) === index);
function isWeekEdit(value: unknown): value is WeekEdit {
  if (!value || typeof value !== 'object') return false;
  const edit = value as Record<string, unknown>;
  if (typeof edit.workout !== 'string' || !Number.isInteger(edit.week) || (edit.week as number) < 0 || (edit.week as number) >= 52) return false;
  if (edit.kind === 'days') return isDays(edit.days);
  const number = (entry: unknown) => entry === undefined || (typeof entry === 'number' && Number.isFinite(entry));
  return edit.kind === 'value' && BUILD_TARGETS.includes(edit.target as string) && typeof edit.onward === 'boolean'
    && number(edit.amount) && number(edit.pace) && (edit.amount !== undefined || edit.pace !== undefined);
}
const EVENT_FIELDS = ['name', 'date', 'discipline', 'otherDiscipline', 'distanceChoice', 'customAmount', 'customUnit', 'distanceLabel', 'goal'] as const;
function isEventDraft(value: unknown): value is EventDraft {
  return !!value && typeof value === 'object' && EVENT_FIELDS.every(field => typeof (value as Record<string, unknown>)[field] === 'string');
}
const BUILD_TARGETS = ['reps', 'load', 'sets', 'time', 'repeats', 'run_time', 'run_distance'];
function isBuildRule(value: unknown): value is BuildRule {
  if (!value || typeof value !== 'object') return false;
  const rule = value as { kind?: unknown; target?: unknown; amount?: unknown };
  if (rule.kind === 'same' || rule.kind === 'manual') return true;
  if (rule.kind === 'to') return isToRule(value);
  return rule.kind === 'add' && BUILD_TARGETS.includes(rule.target as string)
    && typeof rule.amount === 'number' && Number.isFinite(rule.amount) && rule.amount > 0;
}
/** Whether the draft's week count can be saved. */
export function validBlockWeeks(text: string): boolean {
  const weeks = Number(text);
  return /^\d+$/.test(text.trim()) && Number.isInteger(weeks) && weeks >= 1 && weeks <= 52;
}
/** The block to save: its own workouts only, so what the member does every
 * week carries on beside it. Null without a valid length or any workout.
 * `live` drops a workout archived or deleted since the draft was made. */
export function newBlockRequest(draft: NewBlockDraft, live?: readonly Workout[]): ProgramBody | null {
  if (!validBlockWeeks(draft.weeks)) return null;
  const known = live ?? Object.keys(draft.workoutNames).map(id => ({ id, exercises: [] }) as unknown as Workout);
  const body = newLayeredBlock(draft.source.weeks[0]!, known, { name: draft.name, start: draft.start,
    repeat: draft.repeat, weeks: Number(draft.weeks), picked: draft.picked ?? [], added: draft.added ?? [] });
  if (!body.workout_ids?.length) return null;
  return isBlockDraft({ programId: 'creation', saved: body, draft: body, identities: {} }) ? body : null;
}

/** How many weeks the setup asks for: up to the event's week, or as typed.
 * Null while the event has no usable date or the count isn't 1 to 52. */
export function setupWeeks(draft: NewBlockDraft): number | null {
  if (draft.purpose === 'event') return draft.event ? weeksToEvent(draft.start, draft.event.date) : null;
  return validBlockWeeks(draft.weeks) ? Number(draft.weeks) : null;
}
/** Which weeks are easier: the member's choice, else every 4th in a block
 * long enough to have one. */
export function setupEasy(draft: NewBlockDraft, weeks: number): EasyEvery {
  const chosen = draft.easy === undefined ? 4 : draft.easy;
  return chosen != null && weeks >= chosen ? chosen : null;
}
/** Whether the week of the event is a lighter one: the member's choice,
 * else it is in a program for an event of three weeks or more. */
export function setupEventWeek(draft: NewBlockDraft, weeks: number): boolean {
  if (draft.purpose !== 'event' || weeks < 2) return false;
  return draft.eventWeek === undefined ? weeks >= 3 : draft.eventWeek === 'lighter';
}
/** The program's workouts and their weekdays: as set, else (an older draft)
 * the ticked workouts on the days the usual week has them, then the added
 * ones. Workouts that are gone are left out. */
export function setupRows(draft: NewBlockDraft, live: readonly Workout[]): SetupRow[] {
  const known = (id: string) => live.some(workout => workout.id === id);
  if (draft.rows) return draft.rows.filter(row => known(row.id));
  const week = draft.source.weeks[0]!;
  const rows: SetupRow[] = [];
  const put = (id: string, day: Weekday) => {
    if (!known(id)) return;
    const row = rows.find(entry => entry.id === id) ?? rows[rows.push({ id, days: [] }) - 1]!;
    if (!row.days.includes(day)) row.days.push(day);
  };
  for (const id of draft.picked ?? []) for (const day of WEEKDAYS) if (dayEntries(week, day).includes(id)) put(id, day);
  for (const entry of draft.added ?? []) put(entry.id, entry.day);
  return rows.map(row => ({ id: row.id, days: WEEKDAYS.filter(day => row.days.includes(day)) }));
}
/** How one workout of the program takes part: as chosen, else by a rule of
 * its own when it has one, else with the program. */
export function setupStance(draft: NewBlockDraft, id: string): Stance {
  return draft.stances?.[id] ?? (draft.builds?.[id] !== undefined ? 'own' : 'shared');
}
/** How much the whole program builds: as chosen, else two fifths more
 * running by the peak, with the lifts as written beside runs that follow the
 * program and a step every other week in a program without any. */
export function setupOverall(draft: NewBlockDraft, live: readonly Workout[]): { running: NonNullable<OverallBuild['running']>; lifting: LiftBuild } {
  const runs = setupRows(draft, live).some(row => {
    const workout = live.find(entry => entry.id === row.id);
    return !!workout && setupStance(draft, row.id) === 'shared' && buildsAsRun(workout);
  });
  return { running: draft.overall?.running ?? DEFAULT_RUNNING, lifting: draft.overall?.lifting ?? (runs ? 'same' : 'slow') };
}
/** How each of the program's workouts builds, as the setup shows it: its
 * share of the program's build, its own start and finish, or as written. */
export function setupRules(draft: NewBlockDraft, live: readonly Workout[], miles: boolean): Map<string, ToRule | { kind: 'same' }> {
  const weeks = setupWeeks(draft) ?? 1;
  const building = weekRoles(weeks, setupEasy(draft, weeks), setupEventWeek(draft, weeks)).filter(role => role === 'build').length;
  return sharedRules(setupRows(draft, live).flatMap(row => {
    const workout = live.find(entry => entry.id === row.id);
    return workout ? [{ workout, days: row.days.length, stance: setupStance(draft, row.id),
      own: setupRule(workout, draft.builds?.[row.id], miles, building) }] : [];
  }), setupOverall(draft, live), miles, building);
}
/** The week a program peaks in (0-based): its last building week. */
export function setupPeak(draft: NewBlockDraft, weeks: number): number {
  return peakWeek(weeks, setupEasy(draft, weeks), setupEventWeek(draft, weeks));
}
/** The block the guided setup saves: its own workouts on their days for the
 * weeks asked for, each week filled by the workout's build, then the weeks
 * changed by hand. Null while a step is unfinished. `edits: false` leaves
 * the hand changes out, to tell them from what the rules fill. */
export function setupBlockRequest(draft: NewBlockDraft, live: readonly Workout[], miles: boolean, options: { edits?: boolean } = {}): ProgramBody | null {
  const weeks = setupWeeks(draft);
  if (weeks == null) return null;
  const name = draft.name.trim() || (draft.purpose === 'event' ? draft.event?.name.trim() ?? '' : '');
  const rows = setupRows(draft, live);
  if (rows.some(row => row.days.length === 0)) return null;
  if (WEEKDAYS.some(day => rows.filter(row => row.days.includes(day)).length > MAX_DAY_WORKOUTS)) return null;
  const base = newBlockRequest({ ...draft, name, weeks: String(weeks), picked: [],
    added: rows.flatMap(row => row.days.map(day => ({ id: row.id, day }))) }, live);
  if (!base) return null;
  const easyEvery = setupEasy(draft, weeks), eventWeek = setupEventWeek(draft, weeks);
  const rules = setupRules(draft, live, miles);
  let body = base, dips = false;
  for (const id of base.workout_ids ?? []) {
    const workout = live.find(entry => entry.id === id), rule = rules.get(id);
    if (!workout || !rule) continue;
    dips ||= rule.kind === 'to' && climbs(rule);
    body = applyingBuild(body, workout, rule, { easyEvery, eventWeek, miles });
  }
  body = labelingEventWeek(labelingEasyWeeks(body, dips ? easyEvery : null), dips && eventWeek);
  const holds = (program: ProgramBody) => isBlockDraft({ programId: 'creation', saved: program, draft: program, identities: {} });
  if (!holds(body)) return null;
  if (options.edits !== false) {
    // Whatever order the changes were typed in: a week the later weeks build
    // on from is rebuilt first, the earliest week first, and a week changed
    // on its own is laid over that, so it always holds what was typed.
    const rank = (edit: WeekEdit) => (edit.kind === 'days' ? 0 : edit.onward ? 1 : 2);
    const ordered = [...draft.edits ?? []].sort((a, b) => rank(a) - rank(b) || a.week - b.week);
    for (const edit of ordered) {
      const workout = live.find(entry => entry.id === edit.workout), rule = rules.get(edit.workout);
      if (!workout || !rule || edit.week >= weeks || !base.workout_ids?.includes(edit.workout)) continue;
      let changed = body;
      if (edit.kind === 'days') changed = placingInWeek(body, edit.week, edit.workout, edit.days);
      // A change typed for something the workout no longer builds is left out.
      else if (rule.kind === 'to' && rule.target === edit.target) {
        if (edit.amount !== undefined) changed = settingBuildValue(changed, workout, edit.target, edit.week, edit.amount);
        if (edit.pace !== undefined) changed = settingWeekPace(changed, workout, edit.week, edit.pace);
        if (edit.onward) changed = applyingBuild(changed, workout, rule, { easyEvery, eventWeek, miles, from: edit.week, keep: true });
      }
      // So is one a week can't hold, so the rest of the program stays in reach.
      if (changed !== body && holds(changed)) body = changed;
    }
  }
  return body;
}
/** The draft with one week of one workout changed by hand; a second change
 * of the same kind to that week replaces the first where it stood. */
export function withWeekEdit(edits: readonly WeekEdit[] | undefined, edit: WeekEdit): WeekEdit[] {
  const same = (other: WeekEdit) => other.kind === edit.kind && other.workout === edit.workout && other.week === edit.week;
  const list = edits ?? [];
  return list.some(same) ? list.map(other => (same(other) ? edit : other)) : [...list, edit];
}
/** The hand changes without the ones to one week of one workout. */
export function withoutWeekEdits(edits: readonly WeekEdit[] | undefined, workout: string, week: number): WeekEdit[] {
  return (edits ?? []).filter(edit => !(edit.workout === workout && edit.week === week));
}

export interface WorkoutDetails { name: string; tags: string; notes: string }
export interface WorkoutDetailsDraft { workoutId: string; saved: WorkoutDetails; draft: WorkoutDetails; archived: boolean }
export const workoutDetails = (workout: Workout): WorkoutDetails => ({ name: workout.name, tags: tagsOf(workout).join(', '), notes: workout.notes ?? '' });
export const newWorkoutDetailsDraft = (workout: Workout): WorkoutDetailsDraft => ({ workoutId: workout.id, saved: workoutDetails(workout), draft: workoutDetails(workout), archived: !!workout.archived_at });
function isDetails(value: unknown): value is WorkoutDetails {
  if (!value || typeof value !== 'object') return false;
  const d = value as WorkoutDetails;
  return typeof d.name === 'string' && typeof d.tags === 'string' && typeof d.notes === 'string';
}
export function isWorkoutDetailsDraft(value: unknown): value is WorkoutDetailsDraft {
  if (!value || typeof value !== 'object') return false;
  const d = value as WorkoutDetailsDraft;
  return typeof d.workoutId === 'string' && typeof d.archived === 'boolean' && isDetails(d.saved) && isDetails(d.draft);
}
export function workoutDetailsRequest(draft: WorkoutDetails): { fields: Record<string, unknown> } | { error: string } {
  const name = draft.name.trim();
  if (!name) return { error: 'Give the workout a name.' };
  if (name.length > 80) return { error: 'Use a name of up to 80 characters.' };
  const tags = parseTags(draft.tags);
  if (!tags.ok) return { error: tags.error };
  // Send the reviewed values together, including explicit clears. The captured
  // version prevents a newer value being overwritten without review.
  return { fields: { name, tags: tags.tags, notes: draft.notes.trim() || null } };
}
