import { useState, type ReactNode } from 'react';
import { dayEntries } from '../../src/programLayers';
import { RUN_STEP_LIMITS, type RunStepTarget } from '../../src/runSteps';
import { WEEKDAYS, type Weekday } from '../../src/types';
import type { AddKind } from './addToDay';
import { ADD_KINDS } from './addToDay';
import { AddWorkout } from './AddWorkout';
import type { StateResponse } from './api';
import {
  amountText, BUILD_SHAPES, buildChoices, buildSlot, buildValue, climbs, EASY_CHOICES, EASY_LABEL, EVENT_LABEL, EVENT_PERCENT, paceMiddle,
  parseAmount, previewing, toRuleFor, weekAim, weekRoles,
  type BuildAim, type BuildOption, type EasyEvery, type ToRule, type WeekRole,
} from './blockBuild';
import { daysLabel, MAX_DAY_WORKOUTS, shortHours, weekHeadline, weekRunning } from './blockLayers';
import { describeDistance, formatScheduleTime, isRunOnlyWorkout, WEEKDAY_LABELS, type Workout } from './model';
import {
  setupBlockRequest, setupEasy, setupEventWeek, setupOverall, setupPeak, setupRows, setupRules, setupStance, type NewBlockDraft, type SetupRow,
} from './programmingDrafts';
import { buildsAsRun, parseWeekAmount, type LiftBuild, type OverallBuild, type Stance } from './sharedBuild';
import { paceText, parsePace } from './runPlan';
import type { Catalog, Write } from './WorkoutEditor';

const METERS_PER_MILE = 1609.344;
/** Where a pace starts when the run has none: 6:00 a kilometer, about 9:40 a mile. */
const FRESH_PACE = 360;

/** "9:15 /mi" or "140–150 bpm": what a run aims for, in a few characters. */
export function aimText(target: RunStepTarget | undefined, miles: boolean): string {
  if (!target) return '';
  return target.type === 'pace' ? `${paceText(paceMiddle(target), miles)} /${miles ? 'mi' : 'km'}` : `${target.min_bpm}–${target.max_bpm} bpm`;
}

/** "Run", "Activity" or "Workout": the small tag beside a workout's name. */
export function kindTag(workout: Workout): string {
  return workout.exercises.length === 0 ? 'Activity' : isRunOnlyWorkout(workout) ? 'Run' : 'Workout';
}

/** A field that keeps what is typed while it is being typed, and passes on
 * each value that can be used. `lazy` passes a value on once, when the
 * field is left or Enter is pressed, for a change that builds on the last
 * one; a value that can't be used then stays in the field, marked. Enter
 * there settles the field and goes no further (the setup's own Enter moves
 * to the next step). */
export function TypedField({ label, shown, commit, disabled, mode = 'decimal', lazy = false }: {
  label: string; shown: string; commit: (text: string) => boolean; disabled?: boolean; mode?: 'decimal' | 'numeric' | 'text'; lazy?: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const settle = () => {
    if (lazy && text != null && text.trim() !== shown && !commit(text)) { setBad(true); return; }
    setText(null);
    setBad(false);
  };
  return (
    <input className="short" inputMode={mode} aria-label={label} aria-invalid={bad || undefined} value={text ?? shown} disabled={disabled}
      onChange={(event) => { setText(event.target.value); setBad(lazy ? false : !commit(event.target.value)); }}
      onKeyDown={lazy ? (event) => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); settle(); } } : undefined}
      onBlur={settle} />
  );
}

/** The seven weekdays as on and off buttons. */
export function DayToggles({ label, days, full = [], disabled, onChange }: {
  label: string; days: readonly Weekday[]; full?: readonly Weekday[]; disabled?: boolean; onChange: (days: Weekday[]) => void;
}) {
  return (
    <div className="day-toggles" role="group" aria-label={label}>
      {WEEKDAYS.map((day) => {
        const on = days.includes(day);
        const noRoom = !on && full.includes(day);
        return (
          <button key={day} type="button" className={on ? 'on' : undefined} aria-pressed={on} aria-label={WEEKDAY_LABELS[day]}
            title={noRoom ? `${WEEKDAY_LABELS[day]} has no room for another workout` : undefined} disabled={disabled || noRoom}
            onClick={() => onChange(WEEKDAYS.filter((other) => (other === day ? !on : days.includes(other))))}>
            {WEEKDAY_LABELS[day].slice(0, 3)}
          </button>
        );
      })}
    </div>
  );
}

function Segmented<T extends string>({ label, value, choices, disabled, onChange }: {
  label: string; value: T; choices: readonly { value: T; label: string }[]; disabled?: boolean; onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {choices.map((choice) => (
        <button key={choice.value} type="button" className={choice.value === value ? 'on' : undefined} aria-pressed={choice.value === value}
          disabled={disabled} onClick={() => onChange(choice.value)}>{choice.label}</button>
      ))}
    </div>
  );
}

const unitOf = (option: BuildOption) => (option.counted ? option.name : option.unit);

/** How much more running the peak week holds, as the choices offered. */
const RUNNING_CHOICES = [
  { value: '1', label: 'Hold' }, { value: '1.2', label: 'A little · +20%' }, { value: '1.4', label: 'Steady · +40%' }, { value: '1.6', label: 'A lot · +60%' },
] as const;
const LIFT_CHOICES: readonly { value: LiftBuild; label: string }[] = [
  { value: 'same', label: 'Stay as written' }, { value: 'slow', label: 'A step every other week' }, { value: 'steady', label: 'A step every week' },
];
const LIFT_NOTES: Record<LiftBuild, string> = {
  same: 'The same sets, reps and loads every week, so the rest of the program can build.',
  slow: 'A rep more, or a few seconds on a hold, every other week.',
  steady: 'A step of load every week, or a rep where there is no load.',
};
const STANCES: readonly { value: Stance; label: string }[] = [
  { value: 'shared', label: 'With the program' }, { value: 'own', label: 'Its own target' }, { value: 'same', label: 'Stays as written' },
];

const TARGET_LABELS: Record<string, string> = { reps: 'Reps', load: 'Load', sets: 'Sets', time: 'Time', repeats: 'Repeats', run_time: 'Time', run_distance: 'Distance' };

/** Small bars, one a week, of what a workout builds. */
export function BuildBars({ values, roles }: { values: readonly number[]; roles: readonly WeekRole[] }) {
  const low = Math.min(...values, 0);
  const span = Math.max(...values) - low || 1;
  return (
    <span className="build-bars" aria-hidden="true">
      {values.map((value, index) => (
        <i key={index} className={roles[index] === 'build' ? undefined : 'light'} style={{ height: `${Math.max(12, Math.round(100 * (value - low) / span))}%` }} />
      ))}
    </span>
  );
}

/**
 * Step 2 of starting a program (owner, 2026-12-15: picking workouts for a
 * week did not say the program builds, and the next step could only add an
 * amount a week; then, a finish for every workout was odd for a member with
 * one overall goal). The program's build is set once: how much more running
 * its peak week holds, and whether the lifts build too. Each workout is one
 * row that takes its share of that, keeps a start and a finish of its own
 * (with a pace or heart rate for a run), or stays as written. Every week
 * shows as it is set, and stays the member's to change on the next step.
 */
export function BuildStep({ state, accountId, catalog, write, busy, miles, draft, change, live, weeks, summary, coach }: {
  state: StateResponse; accountId: string; catalog: Catalog; write: Write; busy: boolean; miles: boolean;
  draft: NewBlockDraft; change: (patch: Partial<NewBlockDraft>) => void; live: readonly Workout[]; weeks: number;
  /** "Winter 5K · Sat, Feb 6 · 8 weeks from Mon, Dec 14". */
  summary: string;
  /** The way over to the coach handoff, shown under the lead. */
  coach?: ReactNode;
}) {
  const usual = draft.source.weeks[0]!;
  const rows = setupRows(draft, live);
  const rules = setupRules(draft, live, miles);
  const easyEvery = setupEasy(draft, weeks);
  const eventWeek = setupEventWeek(draft, weeks);
  const roles = weekRoles(weeks, easyEvery, eventWeek);
  const building = roles.filter((role) => role === 'build').length;
  const peak = setupPeak(draft, weeks);
  const options = { easyEvery, eventWeek, miles };
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState<AddKind | null>(null);
  const known = (id: string) => live.find((workout) => workout.id === id);
  const usualDays = (id: string) => WEEKDAYS.filter((day) => dayEntries(usual, day).includes(id));
  const usualIds = WEEKDAYS.flatMap((day) => dayEntries(usual, day)).filter((id, index, all) => all.indexOf(id) === index && !!known(id));
  const beside = usualIds.filter((id) => !rows.some((row) => row.id === id));
  const fullDays = WEEKDAYS.filter((day) => rows.filter((row) => row.days.includes(day)).length >= MAX_DAY_WORKOUTS);
  const setRows = (next: SetupRow[]) => change({ rows: next });
  const setRule = (id: string, rule: ToRule) => change({ rows, builds: { ...(draft.builds ?? {}), [id]: rule }, stances: { ...(draft.stances ?? {}), [id]: 'own' } });
  const overall = setupOverall(draft, live);
  const setOverall = (patch: OverallBuild) => change({ rows, overall: { ...(draft.overall ?? {}), ...patch } });
  // A workout given its own target starts from the share it had, so nothing jumps.
  const setStance = (id: string, stance: Stance) => {
    const shared = rules.get(id);
    const seeded = stance === 'own' && draft.builds?.[id] === undefined && shared?.kind === 'to';
    change({ rows, stances: { ...(draft.stances ?? {}), [id]: stance }, ...(seeded ? { builds: { ...(draft.builds ?? {}), [id]: shared } } : {}) });
    if (stance === 'own') setOpen(id);
  };
  const follows = rows.flatMap((row) => { const workout = known(row.id); return workout && setupStance(draft, row.id) === 'shared' ? [workout] : []; });
  const sharedRuns = follows.some((workout) => buildsAsRun(workout));
  const sharedLifts = follows.some((workout) => !buildsAsRun(workout) && buildChoices(workout, miles).length > 0);
  const addRow = (id: string) => {
    if (!rows.some((row) => row.id === id)) setRows([...rows, { id, days: usualDays(id).filter((day) => !fullDays.includes(day)) }]);
    setOpen(id);
    setAdding(null);
  };
  const remove = (id: string) => {
    const builds = { ...(draft.builds ?? {}) }, stances = { ...(draft.stances ?? {}) };
    delete builds[id];
    delete stances[id];
    change({ rows: rows.filter((row) => row.id !== id), builds, stances, edits: (draft.edits ?? []).filter((edit) => edit.workout !== id) });
    if (open === id) setOpen(null);
  };

  const body = setupBlockRequest(draft, live, miles, { edits: false });
  const totals = body ? body.weeks.map((_, index) => weekRunning(body, index, live)) : [];
  const charted = totals.length > 0 && totals.every((total) => total !== null && total.kind === totals[0]!.kind);
  const amounts = charted ? totals.map((total) => (total!.kind === 'time' ? total!.seconds : total!.meters)) : [];
  const timed = totals[0]?.kind === 'time';
  const amountLabel = (value: number) => (timed ? shortHours(value) : describeDistance(value, miles));
  // Above a bar there is room for "1:40" or "12.5"; the words are in the line below the chart.
  const barLabel = (value: number) => {
    if (!timed) return String(Math.round(value / (miles ? METERS_PER_MILE : 1000) * 10) / 10);
    const minutes = Math.round(value / 60);
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
  };
  const most = Math.max(...amounts, 1);
  // The peak as asked for while it can be met in what the week adds up in; else what the weeks come to.
  const running = overall.running;
  const askedPeak = charted && 'peak' in running && running.kind === (timed ? 'time' : 'distance') ? running.peak : null;
  const typedPeak = (value: number) => (timed ? shortHours(value) : String(Math.round(value / (miles ? METERS_PER_MILE : 1000) * 100) / 100));
  const offPeak = askedPeak != null && Math.abs(askedPeak - amounts[peak]!) >= (timed ? 60 : (miles ? METERS_PER_MILE : 1000) / 20);
  const setPeak = (text: string) => {
    const value = parseWeekAmount(text, timed, miles);
    if (value == null) return false;
    setOverall({ running: { kind: timed ? 'time' : 'distance', peak: value } });
    return true;
  };

  return (
    <>
      <h2 id="block-new-title">How much will the program build?</h2>
      <p className="setup-lead">
        Set the build once for the whole program. Each workout takes its share, and any one of them can have a target of its own. You can change any week on the next step.
      </p>
      {coach}
      <div className={charted ? 'build-layout charted' : 'build-layout'}>
        <div className="build-main">
          <p className="build-summary">{summary}</p>
          <section className="build-program" aria-label="The whole program">
            {sharedRuns && (
              <div className="build-field">
                <span className="build-label">Running each week</span>
                {charted && weeks > 1 && (
                  <span className="build-range">
                    <span className="build-end">
                      <span className="kicker">Week 1</span>
                      <span className="build-now">{amountLabel(amounts[0]!)}</span>
                    </span>
                    <span className="build-arrow" aria-hidden="true">→</span>
                    <span className="build-end">
                      <span className="kicker">Week {peak + 1} · peak</span>
                      <span className="build-input">
                        <TypedField lazy mode="text" label={`Running in week ${peak + 1}, the peak, in ${timed ? 'hours and minutes' : miles ? 'miles' : 'kilometers'}`}
                          shown={typedPeak(askedPeak ?? amounts[peak]!)} commit={setPeak} disabled={busy} />
                        {!timed && <span className="muted">{miles ? 'mi' : 'km'}</span>}
                      </span>
                    </span>
                  </span>
                )}
                <Segmented label="How much the running builds" value={'ratio' in running ? String(running.ratio) : ''} disabled={busy}
                  onChange={(value) => setOverall({ running: { ratio: Number(value) } })} choices={RUNNING_CHOICES} />
                {offPeak && <span className="muted fine">The runs as they are come to {amountLabel(amounts[peak]!)}.</span>}
                {!charted && <span className="muted fine">Each run that follows the program grows by this much.</span>}
              </div>
            )}
            {sharedLifts && (
              <div className="build-field">
                <span className="build-label">Lifts and routines</span>
                <Segmented label="How the lifts and routines build" value={overall.lifting} disabled={busy}
                  onChange={(lifting) => setOverall({ lifting })} choices={LIFT_CHOICES} />
                <span className="muted fine">{LIFT_NOTES[overall.lifting]}</span>
              </div>
            )}
            <div className="build-field">
              <span className="build-label">Weeks</span>
              <span className="build-choice">
                <label htmlFor="block-easy">Easier week</label>
                <select id="block-easy" value={draft.easy === undefined ? 4 : draft.easy ?? 0} disabled={busy}
                  onChange={(event) => change({ easy: (Number(event.target.value) || null) as EasyEvery })}>
                  {EASY_CHOICES.map((choice) => (
                    <option key={choice ?? 0} value={choice ?? 0} disabled={choice != null && weeks < choice}>
                      {choice == null ? 'None' : `Every ${choice === 3 ? '3rd' : `${choice}th`}`}
                    </option>
                  ))}
                </select>
              </span>
              {draft.purpose === 'event' && weeks >= 2 && (
                <span className="build-choice">
                  <label htmlFor="block-event-week">Event week</label>
                  <select id="block-event-week" value={eventWeek ? 'lighter' : 'same'} disabled={busy}
                    onChange={(event) => change({ eventWeek: event.target.value === 'lighter' ? 'lighter' : 'same' })}>
                    <option value="lighter">Lighter, about {EVENT_PERCENT}%</option>
                    <option value="same">Like the other weeks</option>
                  </select>
                </span>
              )}
              <span className="muted fine">An easier week is about four fifths of the week before it.</span>
            </div>
          </section>
          {rows.length > 0 && <h3 className="build-rows-title">Each workout</h3>}
          {rows.length === 0 && <p className="muted">Nothing is in the program yet. Add a workout below, or build one from your week.</p>}
          {rows.flatMap((row) => {
            const workout = known(row.id);
            const rule = rules.get(row.id);
            if (!workout || !rule) return [];
            const preview = previewing(workout, rule, weeks, options);
            const line = (index: number) => {
              const aim = aimText(weekAim(preview, index, workout), miles);
              return `${weekHeadline(workout, preview, index, miles)}${aim ? ` at ${aim}` : ''}`;
            };
            const moves = rule.kind === 'to' && climbs(rule);
            const across = rule.kind === 'same' ? (workout.exercises.length === 0 ? 'An activity: the same every week' : 'The same every week')
              : rule.shape === 'mine' ? `${line(0)}, set week by week`
                : moves ? `${line(0)} → ${line(peak)}` : `${line(0)} every week`;
            const days = row.days.length === 0 ? 'No days yet' : `${daysLabel(row.days)} · ${row.days.length} a week`;
            const isOpen = open === row.id;
            const fromWeek = usualDays(row.id).length > 0;
            const stance = setupStance(draft, row.id);
            const builds = buildChoices(workout, miles).length > 0;
            return [(
              <section key={row.id} className={isOpen ? 'build-row open' : 'build-row'} aria-label={workout.name}>
                <div className={builds ? 'build-row-head staged' : 'build-row-head'}>
                  <span className="build-kind">{kindTag(workout)}</span>
                  <div className="build-name">
                    <strong>{workout.name}</strong>
                    <small className={row.days.length === 0 ? 'problem' : 'muted'}>{days}</small>
                  </div>
                  {builds && (
                    <select className="build-stance" aria-label={`${workout.name}: how it builds`} value={stance} disabled={busy}
                      onChange={(event) => setStance(row.id, event.target.value as Stance)}>
                      {STANCES.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
                    </select>
                  )}
                  {!isOpen && <span className="build-across">{across}</span>}
                  {!isOpen && rule.kind === 'to' && moves && (
                    <BuildBars roles={roles} values={roles.map((_, index) => buildValue(preview, index, workout, rule.target) ?? 0)} />
                  )}
                  {isOpen
                    ? <button type="button" className={fromWeek ? 'ghost' : 'ghost danger'} disabled={busy} onClick={() => remove(row.id)}>{fromWeek ? 'Back to every week' : 'Remove'}</button>
                    : <button type="button" className="ghost" disabled={busy} aria-expanded={false} aria-label={`Change ${workout.name}`} onClick={() => setOpen(row.id)}>Change</button>}
                </div>
                {isOpen && (
                  <div className="build-fields">
                    <div className="build-field">
                      <span className="build-label">Days</span>
                      <DayToggles label={`${workout.name}: days in the program`} days={row.days} full={fullDays} disabled={busy}
                        onChange={(next) => setRows(rows.map((other) => (other.id === row.id ? { ...other, days: next } : other)))} />
                      <span className="muted build-count">{row.days.length === 0 ? 'Pick at least one day' : `${row.days.length} a week`}</span>
                    </div>
                    {rule.kind !== 'to'
                      ? <p className="muted build-note">{workout.exercises.length === 0
                        ? 'An activity has no numbers to build, so it is the same every week.'
                        : 'This workout has no numbers to build here, so it is the same every week.'}</p>
                      : stance === 'own'
                        ? <RuleFields workout={workout} rule={rule} miles={miles} busy={busy} peak={peak} building={building}
                          onChange={(next) => setRule(row.id, next)} />
                        : <p className="muted build-note">{stance === 'shared'
                          ? 'It takes its share of the program’s build above. Choose “Its own target” to type where it starts and where it should be by the end.'
                          : 'It stays as written every week of the program.'}</p>}
                    {rule.kind === 'to' && (
                      <ol className="build-weeks" aria-label={`${workout.name}, week by week`}>
                        {roles.map((role, index) => {
                          const aim = aimText(weekAim(preview, index, workout), miles);
                          return (
                            <li key={index} className={role === 'build' || !moves ? undefined : 'light'}>
                              <span className="kicker">W{index + 1}</span>
                              <strong>{weekHeadline(workout, preview, index, miles)}</strong>
                              {aim && <small>{aim}</small>}
                              {moves && role !== 'build' && <small className="muted">{role === 'easy' ? 'easier' : 'event week'}</small>}
                            </li>
                          );
                        })}
                      </ol>
                    )}
                    <div className="form-actions">
                      <button type="button" className="ghost" disabled={busy} aria-expanded={true} onClick={() => setOpen(null)}>Done</button>
                      <span className="muted fine">Every week stays yours to change on the next step.</span>
                    </div>
                  </div>
                )}
              </section>
            )];
          })}
          <div className="build-add">
            <span className="build-label">Add to the program</span>
            <div className="add-kinds" role="group" aria-label="Add to the program">
              {ADD_KINDS.map((entry) => (
                <button key={entry.kind} type="button" className={adding === entry.kind ? 'add-kind on' : 'add-kind'} disabled={busy}
                  aria-pressed={adding === entry.kind} onClick={() => setAdding(adding === entry.kind ? null : entry.kind)}>{entry.label}</button>
              ))}
            </div>
          </div>
          {adding && (
            <div className="setup-adding">
              <AddWorkout key={adding} initialKind={adding} title="Add to the program" action="Add to the program"
                state={state} accountId={accountId} catalog={catalog} write={write} busy={busy} miles={miles}
                unavailable={(workout) => (rows.some((row) => row.id === workout.id) ? 'Already in the program' : null)}
                onPlace={(id) => addRow(id)} onCancel={() => setAdding(null)} />
            </div>
          )}
        </div>
        {charted && body && (
          <aside className="build-chart" aria-label={`Your ${weeks} weeks`}>
            <div className="build-chart-head">
              <h3>Your {weeks} {weeks === 1 ? 'week' : 'weeks'}</h3>
              <span className="muted">Running in the program{timed ? '' : `, ${miles ? 'miles' : 'kilometers'}`}</span>
            </div>
            <ol className="build-chart-bars">
              {amounts.map((value, index) => {
                const label = body.weeks[index]?.label;
                const light = label === EASY_LABEL || label === EVENT_LABEL;
                return (
                  <li key={index} className={light ? 'light' : undefined}>
                    <span className="build-chart-value">{weeks <= 12 || index === 0 || index === peak || index === weeks - 1 ? barLabel(value) : ''}</span>
                    <i style={{ height: `${Math.max(4, Math.round(100 * value / most))}%` }} aria-hidden="true" />
                    <span className="kicker">W{index + 1}</span>
                    <small className="muted">{label === EASY_LABEL ? 'easier' : label === EVENT_LABEL ? 'event' : ''}</small>
                  </li>
                );
              })}
            </ol>
            <p className="muted">
              {amounts[peak] === amounts[0]
                ? `${amountLabel(amounts[0]!)} a week.`
                : `${amountLabel(amounts[0]!)} in week 1, ${amountLabel(amounts[peak]!)} at the peak in week ${peak + 1}.`}
            </p>
          </aside>
        )}
      </div>
      {beside.length > 0 && (
        <section className="build-beside" aria-label="Stays the same every week">
          <div>
            <span className="kicker">Stays the same every week</span>
            <p className="muted">These keep repeating beside the program and after it ends.</p>
          </div>
          <ul>
            {beside.map((id) => {
              const workout = known(id)!;
              const days = usualDays(id);
              const time = days.map((day) => state.plan?.schedule.times?.[day]?.[id]).find((entry) => !!entry);
              const canBuild = buildChoices(workout, miles).length > 0;
              return (
                <li key={id}>
                  <strong>{workout.name}</strong>
                  <span className="muted">{daysLabel(days)}{time ? ` · ${formatScheduleTime(time)}` : ''}</span>
                  {canBuild && (
                    <button type="button" className="link small" disabled={busy} aria-label={`Build ${workout.name} too`} onClick={() => addRow(id)}>Build this too</button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

/** One workout's start, finish, aim and shape. In a program that is already
 * running, `from` is the week the rule fills from and `startOf` what that
 * week asks for, so a different choice of what builds starts from there. */
export function RuleFields({ workout, rule, miles, busy, peak, building, onChange, from = 0, now = false, startOf }: {
  workout: Workout; rule: ToRule; miles: boolean; busy: boolean; peak: number; building: number; onChange: (rule: ToRule) => void;
  from?: number; now?: boolean; startOf?: (target: BuildOption['target']) => number | null;
}) {
  const first = `week ${from + 1}`;
  const single = from > 0 && peak <= from;
  const choices = buildChoices(workout, miles);
  const option = choices.find((entry) => entry.target === rule.target) ?? choices[0]!;
  const isRun = option.target === 'repeats' || option.target === 'run_time' || option.target === 'run_distance';
  const head = buildSlot(workout);
  const label = TARGET_LABELS[option.target] ?? 'Amount';
  const set = (field: 'start' | 'finish') => (text: string) => {
    const value = parseAmount(option, text);
    if (value == null) return false;
    onChange({ ...rule, [field]: value });
    return true;
  };
  const choose = (target: string) => {
    const next = choices.find((entry) => entry.target === target);
    if (!next || next.target === rule.target) return;
    const fresh = toRuleFor(workout, next, miles, building);
    const asked = startOf?.(next.target);
    onChange({ ...(asked == null ? fresh : { ...fresh, start: asked, finish: asked + (fresh.finish - fresh.start) }), shape: rule.shape, ...(rule.aim ? { aim: rule.aim } : {}) });
  };
  // What the run aims for today, until the member says otherwise.
  const held = isRun ? weekAim({ start: '', repeat: false, weeks: [] }, 0, workout) : undefined;
  const aim: BuildAim = rule.aim ?? (held?.type === 'pace' ? { type: 'pace', start: paceMiddle(held), finish: paceMiddle(held) }
    : held?.type === 'heart_rate' ? { type: 'heart_rate', min: held.min_bpm, max: held.max_bpm } : { type: 'none' });
  const perUnit = miles ? METERS_PER_MILE / 1000 : 1;
  const setAim = (next: BuildAim) => onChange({ ...rule, aim: next });
  const chooseAim = (type: BuildAim['type']) => {
    if (type === aim.type) return;
    if (type === 'none') setAim({ type: 'none' });
    else if (type === 'pace') {
      const from = held?.type === 'pace' ? paceMiddle(held) : Math.round(FRESH_PACE * perUnit / 5) * 5 / perUnit;
      setAim({ type: 'pace', start: from, finish: from });
    } else setAim(held?.type === 'heart_rate' ? { type: 'heart_rate', min: held.min_bpm, max: held.max_bpm } : { type: 'heart_rate', min: 130, max: 150 });
  };
  const setPace = (field: 'start' | 'finish') => (text: string) => {
    const typed = parsePace(text);
    const pace = typed == null ? null : typed / perUnit;
    const { min, max } = RUN_STEP_LIMITS.paceSecondsPerKm;
    if (pace == null || pace < min || pace > max || aim.type !== 'pace') return false;
    setAim({ ...aim, [field]: pace });
    return true;
  };
  const setBpm = (field: 'min' | 'max') => (text: string) => {
    const value = /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
    const { min, max } = RUN_STEP_LIMITS.heartRateBpm;
    if (value == null || value < min || value > max || aim.type !== 'heart_rate') return false;
    const next = { ...aim, [field]: value };
    if (next.min > next.max) return false;
    setAim(next);
    return true;
  };
  const unit = miles ? 'mi' : 'km';
  return (
    <>
      <div className="build-field">
        <span className="build-label">{isRun && option.target !== 'repeats' ? 'Run' : label}</span>
        <span className="build-range">
          <span className="build-end">
            <span className="kicker">Week {from + 1}{now ? ' · now' : ''}</span>
            <span className="build-input">
              <TypedField label={`${workout.name}: ${label.toLowerCase()} in ${first}, in ${unitOf(option)}`} shown={amountText(option, rule.start)} commit={set('start')} disabled={busy} />
              <span className="muted">{unitOf(option)}</span>
            </span>
          </span>
          {rule.shape !== 'mine' && !single && (
            <>
              <span className="build-arrow" aria-hidden="true">→</span>
              <span className="build-end">
                <span className="kicker">Week {peak + 1}{peak > 0 ? ' · peak' : ''}</span>
                <span className="build-input">
                  <TypedField label={`${workout.name}: ${label.toLowerCase()} by week ${peak + 1}, in ${unitOf(option)}`} shown={amountText(option, rule.finish)} commit={set('finish')} disabled={busy} />
                  <span className="muted">{unitOf(option)}</span>
                </span>
              </span>
            </>
          )}
        </span>
        {choices.length > 1 && (isRun
          ? <Segmented label={`${workout.name}: build by`} value={option.target} disabled={busy} onChange={choose}
            choices={choices.map((entry) => ({ value: entry.target, label: TARGET_LABELS[entry.target] ?? entry.name }))} />
          : (
            <select aria-label={`${workout.name}: what builds`} value={option.target} disabled={busy} onChange={(event) => choose(event.target.value)}>
              {choices.map((entry) => <option key={entry.target} value={entry.target}>{TARGET_LABELS[entry.target] ?? entry.name}</option>)}
            </select>
          ))}
      </div>
      {!isRun && head && workout.exercises.filter((slot) => !slot.is_warmup).length > 1 && (
        <p className="muted build-note">Typed for {head.exercise_name}. The other exercises change by the same amount.</p>
      )}
      {isRun && (
        <div className="build-field">
          <span className="build-label">Aim for</span>
          {aim.type === 'pace' && (
            <span className="build-range">
              <span className="build-input">
                <TypedField mode="text" label={`${workout.name}: pace in ${first}, per ${unit}`} shown={paceText(aim.start, miles)} commit={setPace('start')} disabled={busy} />
                <span className="muted">/{unit}</span>
              </span>
              {rule.shape !== 'mine' && !single && (
                <>
                  <span className="build-arrow" aria-hidden="true">→</span>
                  <span className="build-input">
                    <TypedField mode="text" label={`${workout.name}: pace by week ${peak + 1}, per ${unit}`} shown={paceText(aim.finish, miles)} commit={setPace('finish')} disabled={busy} />
                    <span className="muted">/{unit}</span>
                  </span>
                </>
              )}
            </span>
          )}
          {aim.type === 'heart_rate' && (
            <span className="build-range">
              <span className="build-input">
                <TypedField mode="numeric" label={`${workout.name}: heart rate from, in bpm`} shown={String(aim.min)} commit={setBpm('min')} disabled={busy} />
                <span className="muted">to</span>
                <TypedField mode="numeric" label={`${workout.name}: heart rate to, in bpm`} shown={String(aim.max)} commit={setBpm('max')} disabled={busy} />
                <span className="muted">bpm</span>
              </span>
            </span>
          )}
          <Segmented label={`${workout.name}: aim for`} value={aim.type} disabled={busy} onChange={chooseAim}
            choices={[{ value: 'none', label: 'No target' }, { value: 'pace', label: 'Pace' }, { value: 'heart_rate', label: 'Heart rate' }]} />
        </div>
      )}
      {isRun && aim.type === 'pace' && (
        <p className="muted build-note">The run keeps a small range around each pace, as wide as the one it has now. Easier weeks keep the pace of the week before.</p>
      )}
      {!single && (
        <div className="build-field">
          <span className="build-label">In between</span>
          <Segmented label={`${workout.name}: the weeks in between`} value={rule.shape} disabled={busy}
            onChange={(shape) => onChange({ ...rule, shape })} choices={BUILD_SHAPES.map((entry) => ({ value: entry.shape, label: entry.label }))} />
        </div>
      )}
    </>
  );
}
