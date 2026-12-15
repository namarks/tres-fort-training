// One build for the whole program (docs/plans/web-app P2; owner,
// 2026-12-15: a finish for every workout is odd when "they have an overall
// goal and want each exercise to support that goal in aggregate"). The member
// says how much the program builds, and each workout that follows it takes
// its share as an ordinary start-to-finish rule, so its weeks are filled,
// read back and changed by hand exactly as any other. A workout can still
// have a target of its own, or stay as written. Pure; nothing new is stored
// in a saved program.
import { parseRunSteps, RUN_EXERCISE_ID, type RunPlanItem, type RunStep } from '../../src/runSteps';
import { buildChoices, buildSlot, ownValue, setupRule, withAmount, type ToRule } from './blockBuild';
import type { Workout } from './model';

const METERS_PER_MILE = 1609.344;

/** How one workout takes part: with the program's build, by a start and a
 * finish of its own, or as written every week. */
export type Stance = 'shared' | 'own' | 'same';

/** How the lifts that follow the program build: as written, a step of
 * their first number every other week, or a step of load every week. */
export type LiftBuild = 'same' | 'slow' | 'steady';

/** How much the whole program builds. */
export interface OverallBuild {
  /** The peak week's running: a multiple of the first week's (1.4 is 40%
   * more), or the amount itself in seconds or meters. Left out, it holds. */
  running?: { ratio: number } | { kind: 'time' | 'distance'; peak: number };
  /** Left out, the lifts stay as written. */
  lifting?: LiftBuild;
}

/** One workout of the program: the days a week it is on, how it takes
 * part, and the rule it has when it keeps a target of its own. */
export interface SharedRow { workout: Workout; days: number; stance: Stance; own: ToRule | { kind: 'same' } }

/** The most one share multiplies a run by, whatever peak was typed. */
const MOST = 4;

// What a planned run adds to a week: `fixed + per * value` for each day it
// is on, in seconds or meters. `kind` is null when its steps mix the two.
interface RunPart { target: 'run_time' | 'run_distance' | 'repeats'; value: number; kind: 'time' | 'distance' | null; fixed: number; per: number }

function runPart(workout: Workout): RunPart | null {
  const slot = buildSlot(workout);
  if (!slot || slot.exercise_id !== RUN_EXERCISE_ID || !slot.run_steps) return null;
  const parsed = parseRunSteps(slot.run_steps);
  if (!parsed.ok) return null;
  const items: readonly RunPlanItem[] = parsed.items;
  const plain = (item: RunPlanItem): item is RunStep => !('repeat' in item);
  const every = items.flatMap((item) => (plain(item) ? [item] : item.steps));
  const kind = every.every((step) => step.duration_s !== undefined) ? 'time'
    : every.every((step) => step.distance_m !== undefined) ? 'distance' : null;
  const amount = (step: RunStep) => (kind === 'time' ? step.duration_s ?? 0 : kind === 'distance' ? step.distance_m ?? 0 : 0);
  const sum = (steps: readonly RunStep[]) => steps.reduce((total, step) => total + amount(step), 0);
  const whole = (item: RunPlanItem) => (plain(item) ? amount(item) : item.repeat * sum(item.steps));
  const repeated = items.findIndex((item) => !plain(item));
  if (repeated >= 0) {
    const item = items[repeated] as Exclude<RunPlanItem, RunStep>;
    return { target: 'repeats', value: item.repeat, kind, per: sum(item.steps),
      fixed: items.reduce((total, other, index) => total + (index === repeated ? 0 : whole(other)), 0) };
  }
  const work = items.findIndex((item) => plain(item) && item.kind === 'work');
  const at = work >= 0 ? work : 0;
  const main = items[at] as RunStep | undefined;
  if (!main) return null;
  const byTime = main.duration_s !== undefined;
  const value = byTime ? main.duration_s! : main.distance_m;
  if (value === undefined) return null;
  return { target: byTime ? 'run_time' : 'run_distance', value, kind, per: 1,
    fixed: items.reduce((total, other, index) => total + (index === at ? 0 : whole(other)), 0) };
}

/** A planned run's steps as written, or null when it has none that read. */
function runItems(slot: { run_steps?: string | null }): readonly RunPlanItem[] | null {
  const parsed = slot.run_steps ? parseRunSteps(slot.run_steps) : null;
  return parsed?.ok ? parsed.items : null;
}

/** What a run comes to, as a week's running counts it: its time when every
 * step is set by time, its distance when every one is by distance. */
function measure(items: readonly RunPlanItem[]): { kind: 'time' | 'distance'; amount: number } | null {
  const steps = items.flatMap((item) => ('repeat' in item ? Array.from({ length: item.repeat }, () => item.steps).flat() : [item]));
  if (steps.length === 0) return null;
  if (steps.every((step) => step.duration_s !== undefined)) return { kind: 'time', amount: steps.reduce((sum, step) => sum + step.duration_s!, 0) };
  if (steps.every((step) => step.distance_m !== undefined)) return { kind: 'distance', amount: steps.reduce((sum, step) => sum + step.distance_m!, 0) };
  return null;
}

/** A share as a member would type it: whole minutes, a quarter of a mile
 * or kilometer, a whole repeat. */
function typed(target: RunPart['target'], value: number, miles: boolean): number {
  // A half rounds up, whatever a division left in its last decimal place.
  const whole = (count: number) => Math.round(count + 1e-9);
  if (target === 'repeats') return Math.max(1, whole(value));
  if (target === 'run_time') return Math.max(60, whole(value / 60) * 60);
  const quarter = (miles ? METERS_PER_MILE : 1000) / 4;
  return Math.max(quarter, whole(value / quarter) * quarter);
}

/** A workout held level: its first number from what it asks for to the same. */
const level = (workout: Workout, miles: boolean, building: number) => setupRule(workout, { kind: 'same' }, miles, building);

function liftRule(workout: Workout, lifting: LiftBuild, miles: boolean, building: number): ToRule | { kind: 'same' } {
  const options = buildChoices(workout, miles);
  const first = options[0];
  if (!first || lifting === 'same') return level(workout, miles, building);
  // A load can only step up where one is written; a lift with none steps its first number instead.
  const load = options.find((option) => option.target === 'load' && (ownValue(workout, 'load') ?? 0) > 0);
  const option = lifting === 'steady' && load ? load : first;
  const start = ownValue(workout, option.target);
  if (start == null) return level(workout, miles, building);
  // Every week for a load asked to climb steadily; else a step, then a week held.
  const weekly = lifting === 'steady';
  const steps = weekly ? Math.max(building - 1, 0) : Math.max(Math.ceil(building / 2) - 1, 0);
  return { kind: 'to', target: option.target, start, finish: start + option.amount * steps, shape: weekly ? 'even' : 'hold' };
}

/**
 * How each workout of the program builds, given how much the whole program
 * does. A run that follows the program grows its main step (or its repeats)
 * by one share for all of them, so that the peak week's running comes to
 * what was asked: the runs with a target of their own and the ones that stay
 * as written count toward it, and the ones that follow make up the rest.
 * When the week's running can't be added up (runs by time beside runs by
 * distance, or a typed peak in the other one), each grows by the multiple
 * asked for. A run never shrinks in a program asked to build. `building` is
 * the number of weeks that build.
 */
export function sharedRules(rows: readonly SharedRow[], overall: OverallBuild, miles: boolean, building: number): Map<string, ToRule | { kind: 'same' }> {
  const rules = new Map<string, ToRule | { kind: 'same' }>();
  const runs: { row: SharedRow; part: RunPart }[] = [];
  for (const row of rows) {
    if (row.stance === 'own') { rules.set(row.workout.id, row.own); continue; }
    if (row.stance === 'same') { rules.set(row.workout.id, level(row.workout, miles, building)); continue; }
    const part = runPart(row.workout);
    if (part) runs.push({ row, part });
    else rules.set(row.workout.id, liftRule(row.workout, overall.lifting ?? 'same', miles, building));
  }
  if (runs.length === 0) return rules;

  // Every run of the program, to add the week up as the chart does: now and at the peak. A run that follows the
  // program is its steps as written; one with a target of its own is what its rule makes of it, which can be the
  // other measure; a run inside a workout that builds a lift stays as written.
  type End = { row: SharedRow; part: RunPart | null; kind: 'time' | 'distance' | null; start: number; finish: number };
  const ends = rows.flatMap((row): End[] => {
    const part = runPart(row.workout);
    if (part && row.stance === 'shared') return [{ row, part, kind: part.kind, start: part.fixed + part.per * part.value, finish: 0 }];
    const slot = row.workout.exercises.find((entry) => entry.exercise_id === RUN_EXERCISE_ID);
    if (!slot) return [];
    const written = runItems(slot);
    if (!written) return [{ row, part: null, kind: null, start: 0, finish: 0 }];
    const own = part && row.stance === 'own' && row.own.kind === 'to' ? row.own : null;
    // A run set week by week holds its start until the member types the weeks, whatever finish it kept.
    const at = (value: number) => (own ? measure(withAmount(written, own.target, value) ?? written) : measure(written));
    const start = at(own ? own.start : 0), finish = at(own ? (own.shape === 'mine' ? own.start : own.finish) : 0);
    const kind = start && finish && start.kind === finish.kind ? start.kind : null;
    return [{ row, part: null, kind, start: start?.amount ?? 0, finish: finish?.amount ?? 0 }];
  });
  const kind = ends.every((entry) => entry.kind === 'time') ? 'time' : ends.every((entry) => entry.kind === 'distance') ? 'distance' : null;
  const asked = overall.running;
  let share = asked && 'ratio' in asked ? asked.ratio : 1;
  // A run never shrinks in a program asked to build; in one asked to come down, the runs that follow come down
  // as far as it takes, since the others hold.
  let floor = Math.min(1, share);
  if (kind) {
    const now = ends.reduce((total, entry) => total + entry.row.days * entry.start, 0);
    const peak = !asked ? now : 'ratio' in asked ? now * asked.ratio : asked.kind === kind ? asked.peak : null;
    const grows = runs.reduce((total, { row, part }) => total + row.days * part.per * part.value, 0);
    if (peak != null && grows > 0) {
      const held = ends.reduce((total, entry) => total + entry.row.days * (entry.part ? entry.part.fixed : entry.finish), 0);
      share = (peak - held) / grows;
      floor = peak >= now ? 1 : 0;
    }
  }
  share = Math.min(MOST, Math.max(floor, share));
  for (const { row, part } of runs) {
    // Rounding to what a member would type never turns a build into a step down.
    const rounded = share === 1 ? part.value : typed(part.target, part.value * share, miles);
    const finish = share >= 1 ? Math.max(part.value, rounded) : rounded;
    rules.set(row.workout.id, { kind: 'to', target: part.target, start: part.value, finish, shape: 'even' });
  }
  return rules;
}

const STANCES: readonly unknown[] = ['shared', 'own', 'same'];
export const isStance = (value: unknown): value is Stance => STANCES.includes(value);

/** Whether a kept draft's overall build can be used. */
export function isOverallBuild(value: unknown): value is OverallBuild {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const overall = value as { running?: unknown; lifting?: unknown };
  if (overall.lifting !== undefined && overall.lifting !== 'same' && overall.lifting !== 'slow' && overall.lifting !== 'steady') return false;
  if (overall.running === undefined) return true;
  if (!overall.running || typeof overall.running !== 'object') return false;
  const running = overall.running as { ratio?: unknown; kind?: unknown; peak?: unknown };
  const amount = (entry: unknown) => typeof entry === 'number' && Number.isFinite(entry) && entry > 0;
  return 'ratio' in running ? amount(running.ratio) && (running.ratio as number) <= MOST
    : (running.kind === 'time' || running.kind === 'distance') && amount(running.peak);
}

/** The running a new program builds by until the member says: two fifths more by its peak. */
export const DEFAULT_RUNNING = { ratio: 1.4 } as const;

/** Whether a workout's build is its run: a planned run with steps to grow. */
export const buildsAsRun = (workout: Workout) => runPart(workout) !== null;

/** A week's running as typed: "2h 20", "2:20" or minutes for a time, a
 * number of miles or kilometers for a distance. Null when it reads as neither. */
export function parseWeekAmount(text: string, timed: boolean, miles: boolean): number | null {
  const typed = text.trim().toLowerCase();
  if (!timed) {
    // A unit typed after the number is the one meant, whichever the page shows.
    const said = /^(\d+(?:\.\d+)?)\s*(mi|km)?$/.exec(typed);
    const value = said ? Number(said[1]) : 0;
    return value > 0 ? value * ((said![2] ? said![2] === 'mi' : miles) ? METERS_PER_MILE : 1000) : null;
  }
  const clock = /^(\d+)\s*(?:h|:)\s*(\d{1,2})?\s*(?:m|min)?$/.exec(typed);
  if (clock) {
    const minutes = Number(clock[1]) * 60 + Number(clock[2] ?? 0);
    return minutes > 0 && Number(clock[2] ?? 0) < 60 ? minutes * 60 : null;
  }
  const plain = /^(\d+)\s*(?:m|min)?$/.exec(typed);
  return plain && Number(plain[1]) > 0 ? Number(plain[1]) * 60 : null;
}
