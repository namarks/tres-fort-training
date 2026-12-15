// How a block workout builds from week to week (docs/plans/web-app P2,
// guided block setup): one choice per workout fills every week, with an
// easier week every few weeks. A rule is a starting point: any week can
// still be changed by hand. Pure; a rule writes ordinary week targets, so
// nothing new is stored and what a running program shows is read back from them.
import { addDays } from '../../src/calendarProjection';
import { applySlotTargets } from '../../src/programTargets';
import { parseRunSteps, RUN_EXERCISE_ID, RUN_STEP_LIMITS, type RunPlanItem, type RunStep, type RunStepTarget } from '../../src/runSteps';
import { MAX_PROGRAM_LABEL, MAX_PROGRAM_WEEKS, type ProgramWeek, type SlotTargets } from '../../src/types';
import {
  editableFields, mondayOnOrBefore, rampValues, roundFor, settingRunSteps, settingTarget, slotUnit, weekValue,
  type ProgramBody, type TargetField,
} from './blocks';
import type { Slot, Workout } from './model';

const METERS_PER_MILE = 1609.344;

/** What a rule adds to each week. */
export type BuildTarget = 'reps' | 'load' | 'sets' | 'time' | 'repeats' | 'run_time' | 'run_distance';

/** How the weeks between a start and a finish fill in: in even steps, held
 * for two weeks before each step up, or left at the start for the member to
 * set week by week. */
export type BuildShape = 'even' | 'hold' | 'mine';
export const BUILD_SHAPES: { shape: BuildShape; label: string }[] = [
  { shape: 'even', label: 'Even steps' },
  { shape: 'hold', label: 'Hold, then step up' },
  { shape: 'mine', label: 'I’ll set each week' },
];

/** What a run's main step aims for across the program: nothing, a pace that
 * moves from a start to a finish (seconds per kilometer, the middle of the
 * range the step keeps), or one heart rate range. */
export type BuildAim =
  | { type: 'none' }
  | { type: 'pace'; start: number; finish: number }
  | { type: 'heart_rate'; min: number; max: number };

/** `same`: every week as the first. `add`: a fixed amount more each week
 * (seconds, meters, the slot's load unit, or a count). `to`: from a start in
 * the first week to a finish in the last building week, with an optional aim
 * for a run. `manual`: the weeks are the member's own and no rule touches
 * them. */
export type BuildRule =
  | { kind: 'same' }
  | { kind: 'manual' }
  | { kind: 'add'; target: BuildTarget; amount: number }
  | { kind: 'to'; target: BuildTarget; start: number; finish: number; shape: BuildShape; aim?: BuildAim };
export type ToRule = Extract<BuildRule, { kind: 'to' }>;

/** Every Nth week of the block is easier; null for none. */
export type EasyEvery = 3 | 4 | 5 | null;
export const EASY_CHOICES: EasyEvery[] = [null, 3, 4, 5];
/** An easier week's share of the week before it, in percent. */
export const EASY_PERCENT = 80;
export const EASY_LABEL = 'Easier week';
/** The week of the event, when it is lighter: its share of the peak week. */
export const EVENT_PERCENT = 60;
export const EVENT_LABEL = 'Event week';
/** Half the width of a pace range made from one pace, in seconds per kilometer. */
export const PACE_BAND = 6;

/** One thing a workout can add each week, with how its amount is typed. */
export interface BuildOption {
  target: BuildTarget;
  /** "reps", "load", "minutes": what the choice is called. */
  name: string;
  /** The unit an amount is typed in: "rep", "lb", "min", "mi". */
  unit: string;
  /** Stored amount per one of `unit` (60 for minutes kept as seconds). */
  scale: number;
  /** The stored amount a new rule starts with. */
  amount: number;
  /** A load that may go below zero: assistance on a bodyweight exercise or hold. */
  assisted?: boolean;
  /** Whether `unit` takes an "s" for more than one ("2 reps"). */
  counted: boolean;
}

const FIELD_OF: Partial<Record<BuildTarget, TargetField>> = {
  reps: 'target_reps', load: 'target_weight', sets: 'target_sets', time: 'target_duration_s',
};

const isPlannedRunSlot = (slot: Slot | undefined): slot is Slot =>
  !!slot && slot.exercise_id === RUN_EXERCISE_ID && !!slot.run_steps;

/** The slots a workout's weeks count: everything but warm-ups, or all of
 * them when it holds nothing else. */
function workingSlots(workout: Workout): Slot[] {
  const slots = workout.exercises as Slot[];
  const working = slots.filter((slot) => !slot.is_warmup);
  return working.length > 0 ? working : slots;
}

/** The slot a workout's build is read from: its first working one. */
export function buildSlot(workout: Workout): Slot | undefined {
  return workingSlots(workout)[0];
}

function runItems(slot: Slot, targets: SlotTargets | undefined): RunPlanItem[] | null {
  const applied = applySlotTargets(slot, targets);
  const parsed = applied.run_steps ? parseRunSteps(applied.run_steps) : null;
  return parsed?.ok ? parsed.items : null;
}

/** The step a plain run grows: its first work step, else its first step. */
function mainStepIndex(items: readonly RunPlanItem[]): number {
  const plain = (item: RunPlanItem): item is RunStep => !('repeat' in item);
  const work = items.findIndex((item) => plain(item) && item.kind === 'work');
  return work >= 0 ? work : items.findIndex(plain);
}

const repeatIndex = (items: readonly RunPlanItem[]) => items.findIndex((item) => 'repeat' in item);

const KG_IN_LB = 0.45359237;

/** Only a bodyweight exercise or a hold takes a load below zero (assistance);
 * the plan refuses one anywhere else. */
const takesAssistance = (slot: Slot) => slot.exercise_modality === 'bw' || slot.exercise_modality === 'timed';

/** What this workout can add each week, the likeliest first. Empty for an
 * activity or a run with no length to grow. */
export function buildOptions(workout: Workout, miles: boolean): BuildOption[] {
  const slot = buildSlot(workout);
  if (!slot) return [];
  if (slot.exercise_id === RUN_EXERCISE_ID) {
    const items = isPlannedRunSlot(slot) ? runItems(slot, undefined) : null;
    if (!items) return [];
    if (repeatIndex(items) >= 0) return [{ target: 'repeats', name: 'repeats', unit: 'repeat', scale: 1, amount: 1, counted: true }];
    const main = items[mainStepIndex(items)] as RunStep | undefined;
    if (!main) return [];
    if (main.duration_s !== undefined) {
      return [{ target: 'run_time', name: 'minutes', unit: 'min', scale: 60, amount: main.duration_s >= 1800 ? 300 : 120, counted: false }];
    }
    const unit = miles ? METERS_PER_MILE : 1000;
    return [{ target: 'run_distance', name: 'distance', unit: miles ? 'mi' : 'km', scale: unit, amount: unit / 2, counted: false }];
  }
  const fields = editableFields(slot);
  const options: BuildOption[] = [];
  if (fields.includes('target_reps')) options.push({ target: 'reps', name: 'reps', unit: 'rep', scale: 1, amount: 1, counted: true });
  if (fields.includes('target_duration_s')) {
    const base = weekValue({ start: '', repeat: false, weeks: [] }, 0, slot, 'target_duration_s') ?? 0;
    options.push(base >= 120
      ? { target: 'time', name: 'minutes', unit: 'min', scale: 60, amount: 60, counted: false }
      : { target: 'time', name: 'seconds', unit: 'sec', scale: 1, amount: 5, counted: false });
  }
  if (fields.includes('target_weight') && slot.target_weight != null) {
    const unit = slotUnit(slot);
    options.push({ target: 'load', name: 'load', unit, scale: 1, amount: unit === 'kg' ? 2.5 : 5, counted: false, assisted: takesAssistance(slot) });
  }
  options.push({ target: 'sets', name: 'sets', unit: 'set', scale: 1, amount: 1, counted: true });
  return options;
}

/** The rule a workout starts with in a new block: its first option, else
 * the same every week. */
export function defaultBuild(workout: Workout, miles: boolean): BuildRule {
  const first = buildOptions(workout, miles)[0];
  return first ? { kind: 'add', target: first.target, amount: first.amount } : { kind: 'same' };
}

/** What a workout can build from a start to a finish. A plain planned run
 * can be built by time or by distance, whichever its own step uses first;
 * anything else builds what it can add. */
export function buildChoices(workout: Workout, miles: boolean): BuildOption[] {
  const options = buildOptions(workout, miles);
  const first = options[0];
  if (!first || (first.target !== 'run_time' && first.target !== 'run_distance')) return options;
  const unit = miles ? METERS_PER_MILE : 1000;
  const other: BuildOption = first.target === 'run_time'
    ? { target: 'run_distance', name: 'distance', unit: miles ? 'mi' : 'km', scale: unit, amount: unit / 2, counted: false }
    : { target: 'run_time', name: 'minutes', unit: 'min', scale: 60, amount: 300, counted: false };
  return [first, other];
}

const NO_WEEKS: ProgramBody = { start: '', repeat: false, weeks: [] };

/** What a workout asks for as saved, in a rule's stored unit; null when it
 * has no such value (a run by time has no distance). */
export function ownValue(workout: Workout, target: BuildTarget): number | null {
  return buildValue(NO_WEEKS, 0, workout, target);
}

/** Where a start-to-finish rule begins when the workout has no value of its
 * own to start from: half an hour, or three miles or five kilometers. */
function freshStart(target: BuildTarget, miles: boolean): number {
  if (target === 'run_time') return 1800;
  if (target === 'run_distance') return miles ? 3 * METERS_PER_MILE : 5000;
  return 1;
}

/** A start-to-finish rule for one of the workout's choices: from what it
 * asks for today to about half as much again, in the steps its "add" rule
 * would take, over `building` weeks. */
export function toRuleFor(workout: Workout, option: BuildOption, miles: boolean, building: number): ToRule {
  const start = ownValue(workout, option.target) ?? freshStart(option.target, miles);
  const steps = Math.max(0, Math.min(building - 1, Math.max(1, Math.floor(Math.abs(start) / 2 / option.amount))));
  return { kind: 'to', target: option.target, start, finish: start + option.amount * steps, shape: 'even' };
}

function validAim(aim: unknown): aim is BuildAim {
  if (!aim || typeof aim !== 'object') return false;
  const value = aim as { type?: unknown; start?: unknown; finish?: unknown; min?: unknown; max?: unknown };
  const { paceSecondsPerKm: pace, heartRateBpm: bpm } = RUN_STEP_LIMITS;
  const within = (entry: unknown, min: number, max: number) => typeof entry === 'number' && Number.isFinite(entry) && entry >= min && entry <= max;
  if (value.type === 'none') return true;
  if (value.type === 'pace') return within(value.start, pace.min, pace.max) && within(value.finish, pace.min, pace.max);
  return value.type === 'heart_rate' && Number.isInteger(value.min) && Number.isInteger(value.max)
    && within(value.min, bpm.min, bpm.max) && within(value.max, bpm.min, bpm.max) && (value.min as number) <= (value.max as number);
}

/** Whether a stored value is a start-to-finish rule that can be read. */
export function isToRule(value: unknown): value is ToRule {
  if (!value || typeof value !== 'object') return false;
  const rule = value as Partial<ToRule>;
  return rule.kind === 'to' && typeof rule.target === 'string' && (rule.target as string) in TARGET_NAMES
    && typeof rule.start === 'number' && Number.isFinite(rule.start) && typeof rule.finish === 'number' && Number.isFinite(rule.finish)
    && BUILD_SHAPES.some((entry) => entry.shape === rule.shape) && (rule.aim === undefined || validAim(rule.aim));
}

const TARGET_NAMES: Record<BuildTarget, true> = { reps: true, load: true, sets: true, time: true, repeats: true, run_time: true, run_distance: true };

/** The rule as a workout can take it: one it has no choice for (the
 * workout changed since), or with an amount it can't hold, falls back to
 * the same every week. */
export function usableBuild(workout: Workout, rule: BuildRule | undefined, miles: boolean): BuildRule {
  if (!rule) return defaultBuild(workout, miles);
  if (rule.kind === 'to') {
    const option = buildChoices(workout, miles).find((entry) => entry.target === rule.target);
    const ok = isToRule(rule) && !!option
      && (rule.target === 'load' ? !!option.assisted || (rule.start >= 0 && rule.finish >= 0) : rule.start > 0 && rule.finish > 0);
    if (!ok) return { kind: 'same' };
    const run = rule.target === 'repeats' || rule.target === 'run_time' || rule.target === 'run_distance';
    if (run || rule.aim === undefined) return rule;
    const { aim: _aim, ...rest } = rule;
    return rest;
  }
  if (rule.kind !== 'add') return rule;
  const ok = buildOptions(workout, miles).some((option) => option.target === rule.target)
    && Number.isFinite(rule.amount) && rule.amount > 0;
  return ok ? rule : { kind: 'same' };
}

/**
 * The rule the guided setup shows for a workout, always as a start and a
 * finish: the member's own, an older rule read as one (the same every week
 * starts and finishes level, an amount a week finishes where it would have
 * reached), or the starting point a new program gets. A workout with nothing
 * to build stays the same every week.
 */
export function setupRule(workout: Workout, rule: BuildRule | undefined, miles: boolean, building: number): ToRule | { kind: 'same' } {
  const options = buildChoices(workout, miles);
  const first = options[0];
  if (!first) return { kind: 'same' };
  if (rule?.kind === 'to') {
    const usable = usableBuild(workout, rule, miles);
    if (usable.kind === 'to') return usable;
  }
  const fresh = toRuleFor(workout, first, miles, building);
  if (!rule) return fresh;
  if (rule.kind === 'same') return { ...fresh, finish: fresh.start };
  if (rule.kind === 'manual') return { ...fresh, finish: fresh.start, shape: 'mine' };
  if (rule.kind === 'add' && usableBuild(workout, rule, miles).kind === 'add') {
    const start = ownValue(workout, rule.target);
    if (start != null) return { kind: 'to', target: rule.target, start, finish: start + rule.amount * Math.max(building - 1, 0), shape: 'even' };
  }
  return fresh;
}

const trim = (value: number) => String(Math.round(value * 100) / 100);

/** A rule's value as it is typed: minutes, miles, a count. */
export const amountText = (option: BuildOption, value: number) => trim(value / option.scale);

/** A typed value in the rule's stored unit, or null when it can't be one:
 * counts are whole and at least one, a time is whole seconds, and only a
 * load can be zero, or below it where the exercise takes assistance. */
export function parseAmount(option: BuildOption, text: string): number | null {
  const typed = text.trim().replace(',', '.');
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(typed)) return null;
  const value = Number(typed);
  if (option.target === 'load') return Number.isFinite(value) && (value >= 0 || !!option.assisted) ? value : null;
  if (!(value > 0) || (option.counted && !Number.isInteger(value))) return null;
  const timed = option.target === 'time' || option.target === 'run_time';
  const stored = timed ? Math.round(value * option.scale) : value * option.scale;
  const most = option.target === 'run_time' ? RUN_STEP_LIMITS.durationSeconds : option.target === 'run_distance' ? RUN_STEP_LIMITS.distanceMeters
    : option.target === 'repeats' ? RUN_STEP_LIMITS.repeat : option.target === 'time' ? 6 * 60 * 60 : 100;
  return stored >= 1 && stored <= most ? stored : null;
}

/** One workout's weeks as a rule fills them, apart from any program: what
 * the setup shows before the workout has its days. */
export function previewing(workout: Workout, rule: BuildRule, weeks: number, options: BuildOptions): ProgramBody {
  const week = { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null };
  const blank: ProgramBody = { start: '2000-01-03', repeat: false, weeks: Array.from({ length: Math.max(weeks, 1) }, () => ({ week: { ...week } })) };
  return applyingBuild(blank, workout, rule, options);
}

// ---- writing a rule into the weeks -----------------------------------------

function withoutSlots(week: ProgramWeek, ids: ReadonlySet<string>): ProgramWeek {
  if (!week.targets) return week;
  const targets = Object.fromEntries(Object.entries(week.targets).filter(([id]) => !ids.has(id)));
  const next = { ...week };
  if (Object.keys(targets).length > 0) next.targets = targets;
  else delete next.targets;
  return next;
}

/** Every week after `from` given week `from`'s targets for this workout. */
function flattened<P extends ProgramBody>(program: P, workout: Workout, from: number): P {
  const ids = new Set(workout.exercises.map((slot) => slot.id));
  const source = Object.entries(program.weeks[from]?.targets ?? {}).filter(([id]) => ids.has(id));
  const weeks = program.weeks.map((week, index) => {
    if (index <= from) return week;
    const next = withoutSlots(week, ids);
    if (source.length === 0) return next;
    return { ...next, targets: { ...(next.targets ?? {}), ...structuredClone(Object.fromEntries(source)) } };
  });
  return { ...program, weeks };
}

// A week keeps a distance to a tenth of a meter, so an amount read back from
// two weeks is a multiple to within that.
const multipleOf = (value: number, grid: number) => Math.abs(value / grid - Math.round(value / grid)) < 1e-3;

/** Steps counted from the first week's value, so it keeps its own. */
const snapped = (value: number, start: number, grid: number) => start + Math.round((value - start) / grid) * grid;

/** Whole minutes when a long time grows by whole minutes, else the field's own steps. */
function roundTime(seconds: number, start: number, amount: number): number {
  if (start >= 600 && multipleOf(amount, 60)) return Math.max(60, Math.round(snapped(seconds, start, 60)));
  return roundFor('target_duration_s', seconds, 'lb', start);
}

/** Half a mile or kilometer when the run grows by halves, else tenths; a
 * distance under a kilometer in 50 m. */
function roundDistance(meters: number, start: number, amount: number, miles: boolean): number {
  const unit = miles ? METERS_PER_MILE : 1000;
  const grid = start < 1000 ? 50 : multipleOf(amount, unit / 2) ? unit / 2 : unit / 10;
  // Stored to a tenth of a meter, as a typed distance is.
  return Math.max(grid, Math.round(snapped(meters, start, grid) * 10) / 10);
}

function series(start: number, amount: number, from: number, weeks: number, easyEvery: EasyEvery, round: (value: number) => number): number[] {
  return rampValues({ fromWeek: from + 1, start, step: { kind: 'amount', value: amount }, easyEvery, easyPercent: EASY_PERCENT, ceiling: null },
    weeks, round);
}

/** How a rule fills the weeks: which are easier, whether the last is a
 * lighter event week (start-to-finish rules only), and the week it fills
 * from. `keep` has a start-to-finish rule build on from what the first week
 * holds (a week the member changed) instead of the rule's own start; left
 * out, a rule filled from a later week keeps that week. `roles` names every
 * week of a program that is already saved, in place of `easyEvery` and
 * `eventWeek`. */
export interface BuildOptions {
  easyEvery: EasyEvery; from?: number; miles: boolean; eventWeek?: boolean; keep?: boolean; roles?: readonly WeekRole[];
}

/** What a week is to a start-to-finish rule: one that builds, an easier
 * one, or the lighter week of the event. */
export type WeekRole = 'build' | 'easy' | 'event';

/** Each week's role from week `from` (0-based) to the end. The week a rule
 * fills from always builds. */
export function weekRoles(weeks: number, easyEvery: EasyEvery, eventWeek: boolean, from = 0): WeekRole[] {
  return Array.from({ length: Math.max(weeks - from, 0) }, (_, offset): WeekRole => {
    const index = from + offset;
    if (eventWeek && index === weeks - 1 && index > from) return 'event';
    if (easyEvery != null && (index + 1) % easyEvery === 0 && index > from) return 'easy';
    return 'build';
  });
}

/** The last week that builds, where a start-to-finish rule reaches its finish. */
export function peakWeek(weeks: number, easyEvery: EasyEvery, eventWeek: boolean): number {
  return Math.max(weekRoles(weeks, easyEvery, eventWeek).lastIndexOf('build'), 0);
}

/**
 * Each week's value on the way from a start to a finish. Building weeks
 * step up evenly, or hold for two weeks before each step; the first is the
 * start as typed and the last the finish as typed. With `dips`, an easier
 * week is 80% and the event week 60% of the building week before it;
 * without, they repeat it. "I'll set each week" leaves every week at the start.
 */
export function toValues(
  start: number, finish: number, shape: BuildShape, roles: readonly WeekRole[], round: (value: number) => number, dips: boolean,
): number[] {
  if (shape === 'mine') return roles.map(() => start);
  const building = roles.filter((role) => role === 'build').length;
  const last = roles.lastIndexOf('build');
  const levels = shape === 'hold' && building > 2 ? Math.ceil(building / 2) : building;
  let built = 0;
  let previous = start;
  return roles.map((role, index) => {
    if (role === 'build') {
      const level = shape === 'hold' && building > 2 ? Math.floor(built / 2) : built;
      built += 1;
      // A level rule repeats what was typed; only steps between two values are rounded.
      previous = index === 0 || finish === start ? start : index === last ? finish : round(start + (finish - start) * level / (levels - 1));
      return previous;
    }
    if (!dips) return previous;
    const share = (role === 'easy' ? EASY_PERCENT : EVENT_PERCENT) / 100;
    // Lighter is less, which for assistance (below zero) is more of it.
    return round(previous >= 0 ? previous * share : previous * (2 - share));
  });
}

/** A pace to the nearest five seconds a mile or kilometer, as members read it. */
function roundPace(secondsPerKm: number, miles: boolean): number {
  const unit = miles ? METERS_PER_MILE / 1000 : 1;
  return Math.round(secondsPerKm * unit / 5) * 5 / unit;
}

/** The range a step keeps for one pace: `band` either side, in whole
 * seconds whose middle reads back as the pace typed. */
export function paceTarget(middle: number, band: number = PACE_BAND): RunStepTarget {
  const { min, max } = RUN_STEP_LIMITS.paceSecondsPerKm;
  const sum = Math.round(2 * middle);
  const fastest = Math.min(max, Math.max(min, Math.floor((sum - Math.round(2 * band)) / 2)));
  const slowest = Math.min(max, Math.max(fastest, sum - fastest));
  return { type: 'pace', fastest_s_per_km: fastest, slowest_s_per_km: slowest };
}

/** The middle of a pace range, in seconds per kilometer. */
export const paceMiddle = (target: Extract<RunStepTarget, { type: 'pace' }>) => (target.fastest_s_per_km + target.slowest_s_per_km) / 2;

/** Where a run's aim sits: the work step of its repeat, else its main step. */
function aimPlace(items: readonly RunPlanItem[]): { at: number; inner: number | null } | null {
  const group = repeatIndex(items);
  if (group >= 0) {
    const steps = (items[group] as { steps: RunStep[] }).steps;
    const work = steps.findIndex((step) => step.kind === 'work');
    return { at: group, inner: work >= 0 ? work : 0 };
  }
  const main = mainStepIndex(items);
  return main >= 0 ? { at: main, inner: null } : null;
}

function aimStep(items: readonly RunPlanItem[]): RunStep | undefined {
  const place = aimPlace(items);
  if (!place) return undefined;
  const item = items[place.at]!;
  return 'repeat' in item ? item.steps[place.inner ?? 0] : item;
}

/** A step with its target replaced (`undefined` takes it off), keys in stored order. */
function withTarget(step: RunStep, target: RunStepTarget | undefined): RunStep {
  return {
    kind: step.kind,
    ...(step.duration_s !== undefined ? { duration_s: step.duration_s } : { distance_m: step.distance_m }),
    ...(target ? { target } : {}),
  } as RunStep;
}

function withAim(items: readonly RunPlanItem[], target: RunStepTarget | undefined): RunPlanItem[] {
  const place = aimPlace(items);
  if (!place) return [...items];
  return items.map((item, index) => {
    if (index !== place.at) return item;
    return 'repeat' in item
      ? { ...item, steps: item.steps.map((step, inner) => (inner === place.inner ? withTarget(step, target) : step)) }
      : withTarget(item, target);
  });
}

/** A run with what a rule builds set to `value`: its repeats, or its main
 * step's time or distance (replacing the other measure). */
export function withAmount(items: readonly RunPlanItem[], target: BuildTarget, value: number): RunPlanItem[] | null {
  const at = target === 'repeats' ? repeatIndex(items) : mainStepIndex(items);
  const item = items[at];
  if (!item) return null;
  if (target === 'repeats') {
    if (!('repeat' in item)) return null;
    // A run holds a limited number of steps once its repeats are counted
    // out, so the repeats stop where the rest of the run leaves room.
    const others = items.reduce((sum, other, index) => sum + (index === at ? 0 : 'repeat' in other ? other.repeat * other.steps.length : 1), 0);
    const most = Math.max(1, Math.min(RUN_STEP_LIMITS.repeat,
      Math.floor((RUN_STEP_LIMITS.expandedSteps - others) / Math.max(1, item.steps.length))));
    return items.map((other, index) => (index === at ? { ...item, repeat: Math.min(most, Math.max(1, Math.round(value))) } : other));
  }
  if ('repeat' in item || (target !== 'run_time' && target !== 'run_distance')) return null;
  const amount = target === 'run_time'
    ? { duration_s: Math.min(RUN_STEP_LIMITS.durationSeconds, Math.max(1, Math.round(value))) }
    : { distance_m: Math.min(RUN_STEP_LIMITS.distanceMeters, Math.max(1, Math.round(value * 10) / 10)) };
  const step: RunStep = { kind: item.kind, ...amount, ...(item.target ? { target: item.target } : {}) };
  return items.map((other, index) => (index === at ? step : other));
}

/** Whether a start-to-finish rule changes anything from week to week, so
 * easier and event weeks have something to be lighter than. */
export function climbs(rule: ToRule): boolean {
  return rule.shape !== 'mine' && (rule.finish !== rule.start || (rule.aim?.type === 'pace' && rule.aim.start !== rule.aim.finish));
}

/** A start-to-finish rule written into the weeks from `from`. Filled from
 * the first week, that week takes the rule's start; filled from a later
 * one, or with `keep`, that week keeps what it has and the rest build on
 * from it. What the rule holds level (an amount or a pace that starts and
 * finishes the same) then stays at what that week has, never drifting back. */
function applyingTo<P extends ProgramBody>(program: P, workout: Workout, rule: ToRule, options: BuildOptions & { from: number }): P {
  const { from, miles } = options;
  const kept = options.keep ?? from > 0;
  // Lighter weeks stay lighter for a rule that builds, whatever a changed week now holds.
  const dips = climbs(rule);
  const count = program.weeks.length;
  // The week a rule fills from always builds, whatever it is named.
  const roles = options.roles
    ? Array.from({ length: count - from }, (_, offset): WeekRole => (offset === 0 ? 'build' : options.roles![from + offset] ?? 'build'))
    : weekRoles(count, options.easyEvery, !!options.eventWeek, from);
  let next = flattened(program, workout, from);
  const field = FIELD_OF[rule.target];
  if (field) {
    // Every exercise's own value is read before any is written: a superset
    // or circuit shares its sets, so one member's write changes the others.
    const before = next;
    const head = buildSlot(workout);
    const headOwn = head ? weekValue(before, from, head, field) : null;
    if (!head || headOwn == null) return next;
    const stated = slotUnit(head);
    const first = kept ? headOwn : rule.start;
    const last = kept && rule.finish === rule.start ? first : rule.finish;
    for (const slot of workingSlots(workout)) {
      if (slot.exercise_id === RUN_EXERCISE_ID || !editableFields(slot).includes(field)) continue;
      const own = weekValue(before, from, slot, field);
      if (own == null || (field === 'target_weight' && slot.target_weight == null)) continue;
      const unit = slotUnit(slot);
      // The rule is typed for the first exercise; the others move by the
      // same amount from their own, a load in their own unit.
      const inUnit = (amount: number) => field === 'target_weight' && unit !== stated
        ? (stated === 'lb' ? amount * KG_IN_LB : amount / KG_IN_LB) : amount;
      const leads = slot.id === head.id;
      const start = leads ? first : roundFor(field, own + inUnit(first - headOwn), unit, own);
      const finish = leads ? last : roundFor(field, start + inUnit(last - first), unit, start);
      const round = (value: number) => field === 'target_duration_s' ? roundTime(value, start, finish - start) : roundFor(field, value, unit, start);
      toValues(start, finish, rule.shape, roles, round, dips)
        .forEach((value, offset) => { next = settingTarget(next, from + offset, workout, slot, field, value); });
    }
    return next;
  }
  const slot = buildSlot(workout);
  if (!isPlannedRunSlot(slot)) return next;
  const items = runItems(slot, next.weeks[from]?.targets?.[slot.id]);
  if (!items) return next;
  const current = buildValueOf(items, rule.target);
  const first = kept && current != null ? current : rule.start;
  const last = kept && rule.finish === rule.start ? first : rule.finish;
  const round = (value: number) => rule.target === 'run_time' ? roundTime(value, first, last - first)
    : rule.target === 'run_distance' ? roundDistance(value, first, last - first, miles) : Math.max(1, Math.round(value));
  const amounts = toValues(first, last, rule.shape, roles, round, dips);
  // The aim: left as the run has it, taken off, one heart rate range, or a
  // pace that moves with the weeks and holds through the lighter ones.
  const held = aimStep(items)?.target;
  const aim = rule.aim;
  let targets: (RunStepTarget | undefined)[] | null = null;
  if (aim?.type === 'none') targets = roles.map(() => undefined);
  else if (aim?.type === 'heart_rate') targets = roles.map(() => ({ type: 'heart_rate', min_bpm: aim.min, max_bpm: aim.max }));
  else if (aim?.type === 'pace') {
    const band = held?.type === 'pace' ? (held.slowest_s_per_km - held.fastest_s_per_km) / 2 : PACE_BAND;
    const start = kept && held?.type === 'pace' ? paceMiddle(held) : aim.start;
    const finish = kept && aim.finish === aim.start ? start : aim.finish;
    targets = toValues(start, finish, rule.shape, roles, (value) => roundPace(value, miles), false).map((middle) => paceTarget(middle, band));
  }
  amounts.forEach((value, offset) => {
    const sized = withAmount(items, rule.target, value);
    if (!sized) return;
    next = settingRunSteps(next, from + offset, slot, targets ? withAim(sized, targets[offset]) : sized);
  });
  return next;
}

/**
 * The block with one workout's weeks from `from` (0-based) filled by a rule:
 * each starts as week `from` reads, and an `add` rule then grows its target
 * by the amount each week, with every `easyEvery`th week of the block at
 * 80% of the week before. Weeks before `from` keep what they have, and
 * `manual` changes nothing.
 */
export function applyingBuild<P extends ProgramBody>(
  program: P, workout: Workout, rule: BuildRule, options: BuildOptions,
): P {
  const from = Math.min(Math.max(options.from ?? 0, 0), Math.max(program.weeks.length - 1, 0));
  if (rule.kind === 'manual' || program.weeks.length === 0) return program;
  if (rule.kind === 'to') return applyingTo(program, workout, rule, { ...options, from });
  let next = flattened(program, workout, from);
  if (rule.kind === 'same') return next;
  const count = program.weeks.length;
  const field = FIELD_OF[rule.target];
  if (field) {
    const first = buildSlot(workout);
    const stated = first ? slotUnit(first) : 'lb';
    for (const slot of workingSlots(workout)) {
      if (slot.exercise_id === RUN_EXERCISE_ID || !editableFields(slot).includes(field)) continue;
      const start = weekValue(next, from, slot, field);
      if (start == null || (field === 'target_weight' && slot.target_weight == null)) continue;
      const unit = slotUnit(slot);
      // A load's amount is in the unit the choice shows (the first
      // exercise's), so an exercise in the other unit gets the same weight.
      const amount = field === 'target_weight' && unit !== stated
        ? (stated === 'lb' ? rule.amount * KG_IN_LB : rule.amount / KG_IN_LB) : rule.amount;
      const values = series(start, amount, from, count, options.easyEvery,
        (value) => field === 'target_duration_s' ? roundTime(value, start, rule.amount) : roundFor(field, value, unit, start));
      values.forEach((value, offset) => { next = settingTarget(next, from + offset, workout, slot, field, value); });
    }
    return next;
  }
  const slot = buildSlot(workout);
  if (!isPlannedRunSlot(slot)) return next;
  const items = runItems(slot, next.weeks[from]?.targets?.[slot.id]);
  if (!items) return next;
  const at = rule.target === 'repeats' ? repeatIndex(items) : mainStepIndex(items);
  const item = items[at];
  if (!item) return next;
  let values: number[];
  let change: (value: number) => RunPlanItem;
  if (rule.target === 'repeats' && 'repeat' in item) {
    // A run holds a limited number of steps once its repeats are counted
    // out, so the repeats stop where the rest of the run leaves room.
    const others = items.reduce((sum, other, index) => sum + (index === at ? 0 : 'repeat' in other ? other.repeat * other.steps.length : 1), 0);
    const most = Math.max(1, Math.min(RUN_STEP_LIMITS.repeat,
      Math.floor((RUN_STEP_LIMITS.expandedSteps - others) / Math.max(1, item.steps.length))));
    values = series(item.repeat, rule.amount, from, count, options.easyEvery,
      (value) => Math.min(most, Math.max(1, Math.round(value))));
    change = (value) => ({ ...item, repeat: value });
  } else if (rule.target === 'run_time' && !('repeat' in item) && item.duration_s !== undefined) {
    const start = item.duration_s;
    values = series(start, rule.amount, from, count, options.easyEvery,
      (value) => Math.min(RUN_STEP_LIMITS.durationSeconds, roundTime(value, start, rule.amount)));
    change = (value) => ({ ...item, duration_s: value });
  } else if (rule.target === 'run_distance' && !('repeat' in item) && item.distance_m !== undefined) {
    const start = item.distance_m;
    values = series(start, rule.amount, from, count, options.easyEvery,
      (value) => Math.min(RUN_STEP_LIMITS.distanceMeters, roundDistance(value, start, rule.amount, options.miles)));
    change = (value) => ({ ...item, distance_m: value });
  } else {
    return next;
  }
  values.forEach((value, offset) => {
    next = settingRunSteps(next, from + offset, slot, items.map((other, index) => (index === at ? change(value) : other)));
  });
  return next;
}

/** The block's weeks named for their easier ones: each `easyEvery`th week
 * is labeled, and that label is taken off the others. A week's own label
 * is never replaced. */
export function labelingEasyWeeks<P extends ProgramBody>(program: P, easyEvery: EasyEvery): P {
  const weeks = program.weeks.map((week, index) => {
    const easy = easyEvery != null && (index + 1) % easyEvery === 0 && index > 0;
    if (easy && !week.label?.trim()) return { ...week, label: EASY_LABEL.slice(0, MAX_PROGRAM_LABEL) };
    if (!easy && week.label === EASY_LABEL) {
      const next = { ...week };
      delete next.label;
      return next;
    }
    return week;
  });
  return { ...program, weeks };
}

/** The last week named for the event when it is a lighter one, and that
 * name taken off any other week. A week's own label is never replaced. */
export function labelingEventWeek<P extends ProgramBody>(program: P, eventWeek: boolean): P {
  const last = program.weeks.length - 1;
  const weeks = program.weeks.map((week, index) => {
    if (eventWeek && index === last && last > 0 && (!week.label?.trim() || week.label === EASY_LABEL)) return { ...week, label: EVENT_LABEL };
    if (!(eventWeek && index === last) && week.label === EVENT_LABEL) {
      const next = { ...week };
      delete next.label;
      return next;
    }
    return week;
  });
  return { ...program, weeks };
}

// ---- one week changed by hand ------------------------------------------------

/**
 * One week's value of what a workout builds, set by hand. A lift's other
 * exercises move by the same amount as its first, as a rule moves them.
 */
export function settingBuildValue<P extends ProgramBody>(program: P, workout: Workout, target: BuildTarget, index: number, value: number): P {
  if (!program.weeks[index] || !Number.isFinite(value)) return program;
  const field = FIELD_OF[target];
  // A week holds a time in whole seconds.
  if (field === 'target_duration_s') value = Math.max(1, Math.round(value));
  if (field) {
    const head = buildSlot(workout);
    const now = head ? weekValue(program, index, head, field) : null;
    if (!head || now == null || (field === 'target_weight' && value < 0 && !takesAssistance(head))) return program;
    const stated = slotUnit(head);
    let next = program;
    for (const slot of workingSlots(workout)) {
      if (slot.exercise_id === RUN_EXERCISE_ID || !editableFields(slot).includes(field)) continue;
      const own = weekValue(program, index, slot, field);
      if (own == null || (field === 'target_weight' && slot.target_weight == null)) continue;
      const unit = slotUnit(slot);
      const moved = field === 'target_weight' && unit !== stated
        ? (stated === 'lb' ? (value - now) * KG_IN_LB : (value - now) / KG_IN_LB) : value - now;
      next = settingTarget(next, index, workout, slot, field, slot.id === head.id ? value : roundFor(field, own + moved, unit, own));
    }
    return next;
  }
  const slot = buildSlot(workout);
  if (!isPlannedRunSlot(slot)) return program;
  const items = runItems(slot, program.weeks[index]?.targets?.[slot.id]);
  const sized = items ? withAmount(items, target, value) : null;
  return sized ? settingRunSteps(program, index, slot, sized) : program;
}

/** One week's pace for a run, set by hand: the middle of the range its
 * step keeps, as wide as the range it had. */
export function settingWeekPace<P extends ProgramBody>(program: P, workout: Workout, index: number, middle: number): P {
  const slot = buildSlot(workout);
  if (!program.weeks[index] || !isPlannedRunSlot(slot) || !Number.isFinite(middle)) return program;
  const items = runItems(slot, program.weeks[index]?.targets?.[slot.id]);
  if (!items) return program;
  const held = aimStep(items)?.target;
  const band = held?.type === 'pace' ? (held.slowest_s_per_km - held.fastest_s_per_km) / 2 : PACE_BAND;
  return settingRunSteps(program, index, slot, withAim(items, paceTarget(middle, band)));
}

/** What a week's run aims for: the target of its repeat's work step, else
 * of its main step. */
export function weekAim(program: ProgramBody, index: number, workout: Workout): RunStepTarget | undefined {
  const slot = buildSlot(workout);
  if (!isPlannedRunSlot(slot)) return undefined;
  const items = runItems(slot, program.weeks[index]?.targets?.[slot.id]);
  return items ? aimStep(items)?.target : undefined;
}

// ---- reading the weeks ------------------------------------------------------

/** What a rule builds, read from a run's steps. */
function buildValueOf(items: readonly RunPlanItem[], target: BuildTarget): number | null {
  if (target === 'repeats') {
    const item = items[repeatIndex(items)];
    return item && 'repeat' in item ? item.repeat : null;
  }
  const main = items[mainStepIndex(items)];
  if (!main || 'repeat' in main) return null;
  return (target === 'run_time' ? main.duration_s : target === 'run_distance' ? main.distance_m : undefined) ?? null;
}

/** One option's value in a week, in the rule's stored unit. */
export function buildValue(program: ProgramBody, index: number, workout: Workout, target: BuildTarget): number | null {
  const slot = buildSlot(workout);
  if (!slot) return null;
  const field = FIELD_OF[target];
  if (field) return slot.exercise_id === RUN_EXERCISE_ID || !editableFields(slot).includes(field) ? null : weekValue(program, index, slot, field);
  if (!isPlannedRunSlot(slot)) return null;
  const items = runItems(slot, program.weeks[index]?.targets?.[slot.id]);
  return items ? buildValueOf(items, target) : null;
}
// ---- a saved program read as a start and a finish ---------------------------

/** A saved program's weeks by their names: an easier week, the week of the
 * event, or one that builds. */
export function savedRoles(program: ProgramBody): WeekRole[] {
  return program.weeks.map((week) => (week.label === EVENT_LABEL ? 'event' : week.label === EASY_LABEL ? 'easy' : 'build'));
}

/** How often the weeks after `from` are named easier: every 3rd, 4th or
 * 5th, or null when they follow none of those. */
export function savedEasy(program: ProgramBody, from = 0): EasyEvery {
  for (const every of [3, 4, 5] as const) {
    let any = false, fits = true;
    program.weeks.forEach((week, index) => {
      if (index <= from || week.label === EVENT_LABEL) return;
      const due = (index + 1) % every === 0;
      any ||= due;
      if (due !== (week.label === EASY_LABEL)) fits = false;
    });
    if (any && fits) return every;
  }
  return null;
}

/** What one week asks of a workout as a member reads it: a pace is its
 * middle in whole seconds a mile or kilometer, however wide its range, and
 * a distance is in hundredths of one. */
function weekReading(program: ProgramBody, index: number, workout: Workout, miles: boolean): string {
  const unit = miles ? METERS_PER_MILE / 1000 : 1;
  const read = (step: RunStep) => ({
    ...step,
    ...(step.distance_m !== undefined ? { distance_m: Math.round(step.distance_m / unit / 10) } : {}),
    ...(step.target?.type === 'pace' ? { target: ['pace', Math.round(paceMiddle(step.target) * unit)] } : {}),
  });
  const targets = program.weeks[index]?.targets;
  return JSON.stringify((workout.exercises as Slot[]).map((slot) => {
    const applied = applySlotTargets(slot, targets?.[slot.id]);
    const steps = applied.run_steps ? parseRunSteps(applied.run_steps) : null;
    return [applied.target_sets, applied.target_reps, applied.target_reps_max, applied.target_weight,
      applied.target_weight == null ? null : applied.target_weight_unit ?? 'lb', applied.target_duration_s,
      steps?.ok ? steps.items.map((item) => ('repeat' in item ? { ...item, steps: item.steps.map(read) } : read(item))) : applied.run_steps ?? null];
  }));
}

/** How a saved program builds one workout from week `from` on. */
export interface SavedBuild {
  /** From what week `from` asks for to what the peak week asks for. */
  rule: ToRule;
  from: number;
  /** The last building week from `from` on, where the finish is read. */
  peak: number;
  /** Weeks from `from` on that hold something other than the rule fills. */
  apart: number[];
  /** Whether the weeks follow the rule: fewer than half stand apart. */
  follows: boolean;
}

/** The rule that fills the most of a workout's weeks from `at` on as they
 * stand, with the program it would fill and the weeks that then differ.
 * Every number the workout could build by is tried, so one week's changed
 * reps never hide a load that builds: what moves between this week and the
 * peak is tried first and kept on a tie. */
function fitting(program: ProgramBody, workout: Workout, miles: boolean, from: number): {
  at: number; peak: number; rule: ToRule; apart: number[]; filled: ProgramBody;
} | null {
  const count = program.weeks.length;
  if (count === 0) return null;
  const at = Math.min(Math.max(from, 0), count - 1);
  const roles = savedRoles(program);
  const peakFrom = (start: number) => roles.reduce((peak, role, index) => (index > start && role === 'build' ? index : peak), start);
  const peak = peakFrom(at);
  const value = (index: number, target: BuildTarget) => buildValue(program, index, workout, target);
  const choices = buildChoices(workout, miles).filter((option) => value(at, option.target) != null && value(peak, option.target) != null);
  const moves = (option: BuildOption) => value(at, option.target) !== value(peak, option.target);
  const ordered = [...choices.filter(moves), ...choices.filter((option) => !moves(option))];
  if (ordered.length === 0) return null;
  const unit = miles ? METERS_PER_MILE / 1000 : 1;
  // A typed pace is whole seconds a mile or kilometer; a week keeps it to half a second a kilometer.
  const typedPace = (target: Extract<RunStepTarget, { type: 'pace' }>) => Math.round(paceMiddle(target) * unit) / unit;
  const ruleFrom = (option: BuildOption, start: number, shape: BuildShape): ToRule | null => {
    // A typed distance is hundredths of a mile or kilometer; a week keeps it to a tenth of a meter.
    const typed = (amount: number | null) => (amount == null || option.target !== 'run_distance' ? amount
      : Math.round(amount / option.scale * 100) / 100 * option.scale);
    const top = peakFrom(start);
    const first = typed(value(start, option.target)), last = typed(value(top, option.target));
    if (first == null || last == null) return null;
    const rule: ToRule = { kind: 'to', target: option.target, start: first, finish: last, shape };
    if (option.target !== 'repeats' && option.target !== 'run_time' && option.target !== 'run_distance') return rule;
    const held = weekAim(program, start, workout), reached = weekAim(program, top, workout);
    if (held?.type === 'pace') return { ...rule, aim: { type: 'pace', start: typedPace(held), finish: reached?.type === 'pace' ? typedPace(reached) : typedPace(held) } };
    if (held?.type === 'heart_rate') return { ...rule, aim: { type: 'heart_rate', min: held.min_bpm, max: held.max_bpm } };
    return { ...rule, aim: { type: 'none' } };
  };
  const now = Array.from({ length: count }, (_, index) => weekReading(program, index, workout, miles));
  let best: { option: BuildOption; shape: BuildShape; apart: number[]; filled: ProgramBody } | null = null;
  if (at < count - 1) {
    search: for (const option of ordered) {
      for (let start = 0; start <= at; start += 1) {
        for (const shape of ['even', 'hold'] as const) {
          const rule = ruleFrom(option, start, shape);
          if (!rule) continue;
          const filled = applyingBuild(program, workout, rule, { easyEvery: null, roles, from: start, miles, keep: false });
          const apart = now.flatMap((reading, index) => (index >= at && reading !== weekReading(filled, index, workout, miles) ? [index] : []));
          if (!best || apart.length < best.apart.length) best = { option, shape, apart, filled };
          if (best.apart.length === 0) break search;
        }
      }
    }
  }
  const rule = ruleFrom(best?.option ?? ordered[0]!, at, best?.shape ?? 'even');
  return rule ? { at, peak, rule, apart: best?.apart ?? [], filled: best?.filled ?? program } : null;
}

/**
 * One workout of a saved program read as a start and a finish (owner,
 * 2026-12-15): what week `from` asks for, and what the last building week
 * asks for. Nothing more is stored than the weeks, so the shape between is
 * the one that fills the most of them as they stand, tried from every week
 * up to `from` (a rule is refilled from the week it was changed in). The
 * weeks it leaves out stand apart. Null for a workout with nothing to build.
 */
export function readBuild(program: ProgramBody, workout: Workout, miles: boolean, from = 0): SavedBuild | null {
  const fit = fitting(program, workout, miles, from);
  if (!fit) return null;
  return { rule: fit.rule, from: fit.at, peak: fit.peak, apart: fit.apart, follows: fit.apart.length * 2 < program.weeks.length - fit.at };
}

/** One week that stands apart put back to what the workout's build fills
 * it with; the other weeks, and that week's days and label, stay. */
export function backToBuild<P extends ProgramBody>(program: P, workout: Workout, miles: boolean, from: number, index: number): P {
  const fit = fitting(program, workout, miles, from);
  if (!fit || !fit.apart.includes(index)) return program;
  const ids = new Set(workout.exercises.map((slot) => slot.id));
  const built = Object.entries(fit.filled.weeks[index]?.targets ?? {}).filter(([id]) => ids.has(id));
  const weeks = program.weeks.map((week, at) => {
    if (at !== index) return week;
    const cleared = withoutSlots(week, ids);
    return built.length === 0 ? cleared : { ...cleared, targets: { ...(cleared.targets ?? {}), ...structuredClone(Object.fromEntries(built)) } };
  });
  return { ...program, weeks };
}

/** A saved program with one workout refilled by a start-to-finish rule from
 * week `from` on: that week takes the rule's start, and the weeks before it
 * keep what they asked for. Given what the weeks read as before the change
 * (`read`, with nothing set apart), only what was changed is refilled: a new
 * pace leaves each week's amount as it is, and a new amount each week's
 * pace, so a week never shifts by the rounding of a line drawn again. */
export function refilling<P extends ProgramBody>(
  program: P, workout: Workout, rule: ToRule, from: number, miles: boolean, read?: SavedBuild | null,
): P {
  const full = applyingBuild(program, workout, rule, { easyEvery: null, roles: savedRoles(program), from, miles, keep: false });
  if (!read || read.apart.length > 0 || read.from !== from || rule.shape !== read.rule.shape || rule.target !== read.rule.target) return full;
  const sameAmount = rule.start === read.rule.start && rule.finish === read.rule.finish;
  const sameAim = JSON.stringify(rule.aim ?? null) === JSON.stringify(read.rule.aim ?? null);
  if (sameAmount && sameAim) return program;
  if (!sameAmount && !sameAim) return full;
  let next = full;
  for (let index = from; index < program.weeks.length; index += 1) {
    if (sameAmount) {
      const amount = buildValue(program, index, workout, rule.target);
      if (amount != null) next = settingBuildValue(next, workout, rule.target, index, amount);
    } else {
      const aim = weekAim(program, index, workout);
      if (aim?.type === 'pace') next = settingWeekPace(next, workout, index, paceMiddle(aim));
    }
  }
  return next;
}

/** The weeks after `index` built on from what week `index` now holds, up to
 * the finish the program already reaches. */
export function buildingOnFrom<P extends ProgramBody>(program: P, workout: Workout, index: number, miles: boolean): P {
  const read = readBuild(program, workout, miles, index);
  if (!read || read.from !== index) return program;
  return applyingBuild(program, workout, read.rule, { easyEvery: null, roles: savedRoles(program), from: index, miles, keep: true });
}

// ---- a block that ends at an event ------------------------------------------

/** Weeks from a start Monday so the event's week is the block's last; null
 * when the event is before the start or more than a year of weeks away. */
export function weeksToEvent(start: string, eventDate: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate) || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;
  const last = mondayOnOrBefore(eventDate);
  if (last < start) return null;
  let weeks = 1;
  for (let monday = start; monday < last; monday = addDays(monday, 7)) {
    weeks += 1;
    if (weeks > MAX_PROGRAM_WEEKS) return null;
  }
  return weeks;
}
