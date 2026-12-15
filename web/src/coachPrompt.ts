import { addDays } from '../../src/calendarProjection';
import { dayEntries } from '../../src/programLayers';
import { WEEKDAYS, type Weekday } from '../../src/types';
import { climbs, EASY_PERCENT, EVENT_PERCENT, EASY_LABEL, EVENT_LABEL, paceMiddle, previewing, weekAim, type ToRule } from './blockBuild';
import { blockDays, blockWorkouts, daysIn, shortHours, weekHeadline, weekRunning } from './blockLayers';
import { shortDate, type ProgramBody } from './blocks';
import { describeDistance, WEEKDAY_LABELS, type Workout } from './model';
import {
  MAX_COACH_WORDS, setupBlockRequest, setupEasy, setupEventWeek, setupPeak, setupRows, setupRules, setupStance, setupWeeks, type NewBlockDraft,
} from './programmingDrafts';
import { paceText } from './runPlan';

/**
 * What the member hands to their own AI app (docs/plans/web-app P2, the
 * coach handoff): plain text they read, can change, and paste themselves.
 * It carries only what is on the page, the program and the plan's own
 * workouts by name, never completed activities or anything a provider
 * supplied. The AI app reads the plan and saves through its own connection.
 */

const short = (day: Weekday) => WEEKDAY_LABELS[day].slice(0, 3);
/** "Mon", "Mon and Wed", "Mon, Wed and Fri". */
const dayList = (days: readonly Weekday[]) => {
  const names = days.map(short);
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};
/** "Mon, Dec 14, 2026". */
export const longDate = (ymd: string) => `${shortDate(ymd)}, ${ymd.slice(0, 4)}`;
const weeksText = (weeks: number) => `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
/** One line of the member's own words: no line breaks, no stray quotes at the ends. */
const quoted = (words: string) => `"${words.trim().replace(/\s+/g, ' ').slice(0, MAX_COACH_WORDS)}"`;

/** What one week asks of a workout: "30 min at 9:15 /mi", "3 × 8 · 53 lb". */
function weekLine(workout: Workout, program: ProgramBody, index: number, miles: boolean): string {
  const head = weekHeadline(workout, program, index, miles);
  const aim = weekAim(program, index, workout);
  const aimed = !aim ? '' : aim.type === 'pace' ? `${paceText(paceMiddle(aim), miles)} /${miles ? 'mi' : 'km'}` : `${aim.min_bpm} to ${aim.max_bpm} bpm`;
  return aimed ? `${head} at ${aimed}` : head;
}

/**
 * The prompt for a program still being set up in this browser: the goal,
 * the dates, every workout filled in so far, what repeats beside it, and
 * how to save. Null until the first step gives the program a length.
 */
export function draftPrompt(draft: NewBlockDraft, live: readonly Workout[], miles: boolean, words: string): string | null {
  const weeks = setupWeeks(draft);
  if (weeks == null) return null;
  const end = addDays(draft.start, weeks * 7 - 1);
  const event = draft.purpose === 'event' ? draft.event : undefined;
  const lines: string[] = ['Build me a training program in Très Fort.', ''];
  if (event?.name.trim()) {
    const distance = event.distanceChoice && event.distanceChoice !== 'custom' && event.distanceChoice !== 'text' ? event.distanceChoice
      : event.distanceChoice === 'custom' && event.customAmount.trim() ? `${event.customAmount.trim()} ${event.customUnit}` : event.distanceLabel.trim();
    lines.push(`Goal: ${event.name.trim()}${distance ? ` (${distance})` : ''} on ${longDate(event.date)}.${event.goal.trim() ? ` Goal time ${event.goal.trim()}.` : ''}`);
  }
  lines.push(`Length: ${weeksText(weeks)}, from ${longDate(draft.start)} (${draft.start}) to ${longDate(end)}.`);
  if (draft.name.trim()) lines.push(`Name: ${draft.name.trim()}`);
  if (words.trim()) lines.push('', 'What I want, in my words:', quoted(words));

  const rows = setupRows(draft, live);
  const rules = setupRules(draft, live, miles);
  // The program as it would be saved, hand changes included. While a
  // workout still has no days it is the program without that workout.
  const placed = rows.filter((row) => row.days.length > 0);
  const body = setupBlockRequest(draft, live, miles)
    ?? (placed.length > 0 && placed.length < rows.length ? setupBlockRequest({ ...draft, rows: placed }, live, miles) : null);
  const peak = setupPeak(draft, weeks);
  const options = { easyEvery: setupEasy(draft, weeks), eventWeek: setupEventWeek(draft, weeks), miles };
  const known = (id: string) => live.find((workout) => workout.id === id);
  if (rows.length === 0) {
    lines.push('', 'I have not put any workouts in the program yet. Pick from the workouts in my plan, and ask me before you add a new one.');
  } else {
    lines.push('', 'What I have set so far. Treat it as a starting point and tell me what you change:');
    let building = false;
    // The whole program's build, when its running adds up: what the workouts that follow it share.
    const first = body ? weekRunning(body, 0, live) : null, top = body ? weekRunning(body, peak, live) : null;
    const amount = (total: NonNullable<typeof first>) => (total.kind === 'time' ? shortHours(total.seconds) : describeDistance(total.meters, miles));
    const shares = rows.some((row) => setupStance(draft, row.id) === 'shared' && rules.get(row.id)?.kind === 'to' && climbs(rules.get(row.id) as ToRule));
    const overall = shares && !!first && !!top && first.kind === top.kind && amount(first) !== amount(top);
    if (overall && first && top) {
      lines.push(`- Overall, the running in the program builds from ${amount(first)} a week to ${amount(top)} by week ${peak + 1}. Each workout takes its share of that, unless I gave it a target of its own.`);
    }
    for (const row of rows) {
      const workout = known(row.id), rule = rules.get(row.id);
      if (!workout || !rule) continue;
      const days = row.days.length > 0 ? dayList(row.days) : 'no days picked yet';
      const changed = (draft.edits ?? []).some((edit) => edit.workout === row.id);
      // A workout the program can't hold yet still says how it builds, from its own rule.
      const inBody = !!body?.workout_ids?.includes(row.id);
      const program = inBody ? body! : previewing(workout, rule, weeks, options);
      let text: string;
      if (rule.kind === 'same') text = 'the same every week';
      else if (rule.shape === 'mine') text = `${weekLine(workout, program, 0, miles)} in week 1. I have not set the other weeks`;
      else if (!climbs(rule)) text = `${weekLine(workout, program, 0, miles)} every week`;
      else {
        building = true;
        text = `${weekLine(workout, program, 0, miles)} in week 1, building to ${weekLine(workout, program, peak, miles)} by week ${peak + 1}${rule.shape === 'hold' ? ', holding each amount for a while before stepping up' : ''}`;
        if (overall && setupStance(draft, row.id) === 'own') text += ' (a target I set for this workout)';
      }
      lines.push(`- ${workout.name}, ${days}: ${text}.`);
      if (changed && inBody) {
        // A week changed by hand can hold other days, or none, as well as other numbers.
        const week = (index: number) => {
          const on = daysIn(program, index, row.id);
          if (on.length === 0) return 'not on';
          const moved = on.join() !== row.days.join() ? `on ${dayList(on)}` : '';
          return [moved, weekLine(workout, program, index, miles)].filter(Boolean).join(', ') || 'as usual';
        };
        lines.push(`  I changed some weeks by hand. Week by week: ${program.weeks.map((_, index) => `W${index + 1} ${week(index)}`).join('; ')}.`);
      } else if (changed) {
        lines.push('  I changed some of its weeks by hand too. They are not listed here, so ask me for them.');
      }
    }
    if (building) {
      const easy = options.easyEvery;
      const light = [easy ? `An easier week every ${easy === 3 ? '3rd' : `${easy}th`} week, about ${EASY_PERCENT}% of the week before.` : 'No easier weeks.',
        options.eventWeek ? `The week of the event is lighter, about ${EVENT_PERCENT}% of the peak.` : ''].filter(Boolean);
      lines.push(`- ${light.join(' ')}`);
    }
  }

  const usual = draft.source.weeks[0]!;
  const beside = WEEKDAYS.flatMap((day) => dayEntries(usual, day)).filter((id, index, all) => all.indexOf(id) === index)
    .filter((id) => !!known(id) && !rows.some((row) => row.id === id));
  if (beside.length > 0) {
    lines.push('', `Leave these alone. They repeat every week beside the program: ${beside.map((id) =>
      `${known(id)!.name} (${dayList(WEEKDAYS.filter((day) => dayEntries(usual, day).includes(id)))})`).join(', ')}.`);
  }

  lines.push('', 'How to save it:',
    '1. Read my current plan first, so you use my workouts and their exercises as they are saved.',
    ...(event?.name.trim() ? ['2. If my plan does not have this event yet, save it with set_race.'] : []),
    `${event?.name.trim() ? 3 : 2}. Save one program with set_program, starting ${draft.start}, with one entry per week. List only the program's own workouts in workout_ids, so my repeating week carries on beside it.`,
    `${event?.name.trim() ? 4 : 3}. Put each week's numbers in that week's targets. For a run, copy the run's own steps and change only the time, distance, pace or heart rate. Label an easier week "${EASY_LABEL}" and the week of the event "${EVENT_LABEL}".`,
    `${event?.name.trim() ? 5 : 4}. Then tell me what you saved, week by week. I will check every week in Très Fort and can change any of them by hand.`);
  return lines.join('\n');
}

/** Ready-made asks about a program that is already saved. */
export const COACH_ASKS = [
  'Make next week lighter.',
  'I missed a week. Rework the rest of the program.',
  'Check this program against my last four weeks of training.',
] as const;

/**
 * The prompt for a change to the saved program: which program, where the
 * member is in it, and what they want. `thisWeek` is the week today falls
 * in (0-based), null before the program starts or after it ends.
 */
export function askPrompt(program: ProgramBody, workouts: readonly Workout[], thisWeek: number | null, ask: string): string {
  const weeks = program.weeks.length;
  const end = addDays(program.start, weeks * 7 - 1);
  const name = program.name?.trim();
  const own = blockWorkouts(program, workouts).map((workout) => {
    const { days, varies } = blockDays(program, workout.id);
    return `${workout.name} (${varies ? 'days differ by week' : dayList(days)})`;
  });
  const where = thisWeek != null ? `It is week ${thisWeek + 1} of ${weeks} now, the week of ${longDate(addDays(program.start, thisWeek * 7))}.` : '';
  return [
    'Change my training program in Très Fort.',
    '',
    `The program: ${name ? `${name}, ` : ''}${weeksText(weeks)} from ${longDate(program.start)} to ${longDate(end)}.${where ? ` ${where}` : ''}`,
    ...(own.length > 0 ? [`Its workouts: ${own.join(', ')}.`] : []),
    '',
    'What I want:',
    ask.trim() ? quoted(ask) : '(Ask me what I want changed.)',
    '',
    'How to change it:',
    '1. Read my current plan first. The program is in it with every week\'s targets.',
    '2. Change only what I asked for. Keep every other week, day and target as it is saved, and leave weeks that are already done alone.',
    '3. Save with set_program, sending the whole program back with your change in it.',
    '4. Then tell me what you changed. I will check it in Très Fort.',
  ].join('\n');
}

/** One entry of the plan's history, as `GET /api/plan/history` lists it. */
export interface PlanHistoryItem { version: number; actor: string; operation: string; created_at: number }

/** Writes that set, replace or bring back the program. */
const PROGRAM_WRITES = ['set_program', 'build_program', 'restore_plan', 'update_plan'];

/**
 * The coach's save of the program as it stands: the newest write to the
 * program (history comes newest first), when an AI app made it. Null when
 * the member changed the program after it, or no AI app ever saved one.
 */
export function coachSave(items: readonly PlanHistoryItem[]): { version: number; at: number } | null {
  const last = items.find((item) => PROGRAM_WRITES.includes(item.operation));
  return last && last.actor === 'mcp' && (last.operation === 'set_program' || last.operation === 'build_program')
    ? { version: last.version, at: last.created_at } : null;
}

/** "today at 4:12 PM", "yesterday at 9:05 AM", "on Mon, Dec 14 at 4:12 PM". */
export function savedWhen(at: number, now = Date.now()): string {
  const then = new Date(at), today = new Date(now);
  const ymd = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const time = clockText(at);
  if (ymd(then) === ymd(today)) return `today at ${time}`;
  const before = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (ymd(then) === ymd(before)) return `yesterday at ${time}`;
  return `on ${shortDate(ymd(then))} at ${time}`;
}

/** "4:09 PM" in the browser's own time. */
export function clockText(at: number): string {
  const date = new Date(at);
  const hour = date.getHours(), minute = String(date.getMinutes()).padStart(2, '0');
  return `${hour % 12 === 0 ? 12 : hour % 12}:${minute} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** Where the browser keeps the newest coach save the member said looks good. */
export const coachSeenKey = (accountId: string, planId: string) => `tresfort.coachSeen.v1.${encodeURIComponent(JSON.stringify([accountId, planId]))}`;
type SeenStorage = Pick<Storage, 'getItem' | 'setItem'>;
/** The plan version of the coach save last marked as seen; 0 for none. */
export function coachSeen(storage: SeenStorage | null, accountId: string, planId: string): number {
  try {
    const value = Number(storage?.getItem(coachSeenKey(accountId, planId)));
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  } catch { return 0; }
}
export function markCoachSeen(storage: SeenStorage | null, accountId: string, planId: string, version: number): void {
  try { storage?.setItem(coachSeenKey(accountId, planId), String(version)); } catch { /* The banner shows again next visit. */ }
}
