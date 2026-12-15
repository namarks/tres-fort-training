import { useMemo, useState } from 'react';
import { addDays } from '../../src/calendarProjection';
import { dayEntries } from '../../src/programLayers';
import { WEEKDAYS, type Weekday } from '../../src/types';
import type { StateResponse } from './api';
import { BlockReview, BlockSettings, TargetsByWeek, useBlockEditor, type ActiveBlock } from './BlockEditor';
import { applyingBuild, buildLabel, buildOptions, detectedBuild, EASY_CHOICES, labelingEasyWeeks, type BuildRule, type EasyEvery } from './blockBuild';
import { BlockSetup, listed } from './BlockSetup';
import { AskCoach, CoachBanner, useCoachSave } from './CoachHandoff';
import { eventOf } from './event';
import {
  addingToBlock,
  besideBlock,
  blockDays,
  blockWorkouts,
  dayFull,
  fullDays,
  daysIn,
  daysLabel,
  hasWeekTargets,
  headlineName,
  headlineSlot,
  isPlannedRun,
  placingOn,
  removingFromBlock,
  sortingBlock,
  suggestedSorting,
  weekHeadline,
} from './blockLayers';
import { addingWeek, copyingDown, liveWorkouts, MAX_PROGRAM_WEEKS, relabeling, removingLastWeek, settingRunSteps, shortDate, weekStart, workoutsInBlock, type ProgramBody } from './blocks';
import { applySlotTargets } from '../../src/programTargets';
import { localToday, WEEKDAY_LABELS, type Slot, type Workout } from './model';
import { RunPlanEditor } from './RunPlanEditor';
import { isNewBlockDraft, NEW_BLOCK_DOCUMENT } from './programmingDrafts';
import { useEditorDraft } from './useEditorDraft';
import { WeekAdjustment } from './WeekAdjustmentPanel';
import type { Catalog, Write } from './WorkoutEditor';

/**
 * The Training program tab of Plan: the one place a training block is started, shaped
 * and ended (owner, 2026-11-16). A block holds its own workouts; what the
 * member does every week stays in the Schedule tab's top row and carries on
 * beside it. Starting one is three questions (owner, 2026-11-17).
 */
export function BlockPage({ state, write, busy, accountId, catalog, miles, reload, onEditWorkout, initialStarting = false }: {
  state: StateResponse;
  write: Write;
  busy: boolean;
  accountId: string;
  catalog: Catalog;
  miles: boolean;
  /** Reads the plan again, for what an AI app saved since the page loaded. */
  reload: () => Promise<void>;
  onEditWorkout: (id: string | null) => void;
  /** `#block/start` (the first-run setup's "build a block") opens block setup. */
  initialStarting?: boolean;
}) {
  const today = useMemo(() => localToday(), []);
  const plan = state.plan;
  const [starting, setStarting] = useState(initialStarting);
  const newDraft = useEditorDraft({ accountId, planId: plan?.id ?? 'none', documentId: NEW_BLOCK_DOCUMENT }, isNewBlockDraft);
  const block = useBlockEditor({ state, write, busy, today, accountId });
  const active = block.kind === 'block' ? block : null;
  const startOpen = (starting || !!newDraft.record || newDraft.unreadable) && (!active || !!newDraft.record || newDraft.unreadable);

  if (!plan) {
    return (
      <main className="training-frame block-page">
        <NoBlock onCreate={() => onEditWorkout(null)} />
      </main>
    );
  }
  return (
    <main className="training-frame block-page">
      {block.kind === 'unreadable' && (
        <div className="panel" role="alert">
          <p>This browser's saved program draft could not be read. No change has been sent.</p>
          <button type="button" onClick={block.clear}>Discard unreadable draft</button>
        </div>
      )}
      {startOpen && <BlockSetup accountId={accountId} state={state} write={write} busy={busy} today={today}
        catalog={catalog} miles={miles} reload={reload} onCancel={() => setStarting(false)} />}
      {!active && !startOpen && block.kind !== 'unreadable' && <NoBlock onStart={() => setStarting(true)} />}
      {active && <RunningBlock block={active} state={state} today={today} busy={busy} miles={miles} accountId={accountId} reload={reload} />}
    </main>
  );
}

/** An example, never a suggested prescription or a draft in the member’s plan. */
function NoBlock({ onStart, onCreate }: { onStart?: () => void; onCreate?: () => void }) {
  const minutes = [20, 25, 30, 24];
  const longest = Math.max(...minutes);
  return (
    <section className="program-intro" aria-labelledby="block-none-title">
      <header>
        <h2 id="block-none-title">Plan how your workouts change each week.</h2>
        <p className="muted">Train for an event or pick a number of weeks. Choose which workouts build up and which stay in your usual routine.</p>
      </header>
      <section className="panel program-example" aria-labelledby="program-example-title">
        <div className="example-head">
          <div>
            <p className="kicker">Example · Four weeks</p>
            <h3 id="program-example-title">Thursday run</h3>
          </div>
          <span className="muted">Add 5 minutes each week · Easier week 4</span>
        </div>
        <ol className="example-weeks">
          {minutes.map((duration, index) => (
            <li key={index}>
              <span className="muted">Week {index + 1}</span>
              <strong>{duration} min</strong>
              <span className="example-track" aria-hidden="true">
                <span style={{ width: `${100 * duration / longest}%` }} />
              </span>
            </li>
          ))}
        </ol>
        <p className="muted example-repeat">Tuesday core stays at 10 minutes every week.</p>
      </section>
      <div className="form-actions">
        {onStart
          ? <button type="button" className="primary" onClick={onStart}>Build a program</button>
          : <button type="button" className="primary" onClick={onCreate}>Create a workout first</button>}
        <a href="#plan">Back to schedule</a>
      </div>
    </section>
  );
}

/** Where today is in the block: "Week 2 of 6 · now", before it, or after. */
function blockPosition(block: ActiveBlock, today: string): string {
  const { draft, thisWeek } = block;
  if (thisWeek != null) return `Week ${thisWeek + 1} of ${draft.weeks.length} · now`;
  if (today < draft.start) return `Starts ${shortDate(draft.start)}`;
  return `Ended ${shortDate(addDays(draft.start, draft.weeks.length * 7 - 1))}`;
}

const ordinal = (n: number) => (n === 3 ? '3rd' : `${n}th`);

/** A rule as the member picked it, and the weeks it filled for its workout. */
interface Picked { rule: BuildRule; easyEvery: EasyEvery; weeks: string }

/** One workout's targets in every week, as text: changes when any of them does. */
function weeksOf(program: ProgramBody, workout: Workout): string {
  return JSON.stringify(program.weeks.map((week) => workout.exercises.map((slot) => {
    const targets = week.targets?.[slot.id];
    return targets ? Object.entries(targets).sort(([a], [b]) => a.localeCompare(b)) : null;
  })));
}

function RunningBlock({ block, state, today, busy, miles, accountId, reload }: {
  block: ActiveBlock; state: StateResponse; today: string; busy: boolean; miles: boolean; accountId: string; reload: () => Promise<void>;
}) {
  const plan = state.plan!;
  const { draft, setDraft } = block;
  const [setup, setSetup] = useState(false);
  const [asking, setAsking] = useState(false);
  const coach = useCoachSave(accountId, plan.id, plan.version);
  const ask = () => { setAsking(true); window.setTimeout(() => document.getElementById('coach-ask-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0); };
  const [lighterWeek, setLighterWeek] = useState<number | null>(null);
  const [ending, setEnding] = useState(false);
  // Typed targets not yet saved open with the page, so they are never out of sight.
  const [targetsFor, setTargetsFor] = useState<string | null>(() => {
    for (const key of Object.keys(block.inputs)) {
      let slotId: unknown;
      try { slotId = (JSON.parse(key) as unknown[])[0]; } catch { continue; }
      const owner = plan.workouts.find((workout) => workout.exercises.some((slot) => slot.id === slotId));
      if (owner) return owner.id;
    }
    return null;
  });
  // Workouts the member chose to set week by week, until a rule is picked again.
  const [byHand, setByHand] = useState<string[]>([]);
  const rows = blockWorkouts(draft, plan.workouts);
  const lastDay = addDays(draft.start, draft.weeks.length * 7 - 1);
  const [runFor, setRunFor] = useState<{ workoutId: string; index: number } | null>(null);
  const reveal = (id: string) => window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  // A planned run's week opens its steps; anything else, the week-by-week numbers.
  const openTargets = (workout: Workout, index: number) => {
    if (isPlannedRun(headlineSlot(workout, draft))) {
      setTargetsFor(null);
      setRunFor({ workoutId: workout.id, index });
      reveal('block-run-week');
    } else {
      setRunFor(null);
      setTargetsFor(workout.id);
      reveal('block-targets-title');
    }
  };
  const runWorkout = runFor ? rows.find((workout) => workout.id === runFor.workoutId) : undefined;
  const runSlot = runWorkout ? headlineSlot(runWorkout, draft) : undefined;
  // A rule changed while the block runs fills from this week on; earlier weeks keep what they asked for.
  const from = block.thisWeek ?? 0;
  const draftKey = JSON.stringify(draft);
  const builds = useMemo(
    () => new Map(rows.map((workout) => [workout.id, detectedBuild(draft, workout, miles, from)])),
    // The draft is a new object each render; its text says when it changed.
    [draftKey, plan.workouts, miles, from],
  );
  // A rule picked here stays as picked while the weeks it filled stand. Read
  // back from those weeks it can come out different: a small amount rounds
  // to the steps a load moves in, so "+2" on the way to "+2.5" would
  // otherwise turn into "set by hand" and take the field away mid-typing.
  const [picked, setPicked] = useState<Record<string, Picked>>({});
  const pickedFor = (workout: Workout): Picked | null => {
    const entry = picked[workout.id];
    return entry && entry.weeks === weeksOf(draft, workout) ? entry : null;
  };
  const standing = rows.map(pickedFor).find((entry) => entry?.rule.kind === 'add');
  const easyEvery: EasyEvery = standing ? standing.easyEvery
    : [...builds.values()].find((build) => build.rule.kind === 'add' && build.easyEvery != null)?.easyEvery ?? null;
  const ruleOf = (workout: Workout): BuildRule => byHand.includes(workout.id) ? { kind: 'manual' }
    : pickedFor(workout)?.rule ?? builds.get(workout.id)?.rule ?? { kind: 'manual' };
  const setRule = (workout: Workout, rule: BuildRule) => {
    if (rule.kind === 'manual') {
      setByHand([...byHand.filter((id) => id !== workout.id), workout.id]);
      openTargets(workout, from);
      return;
    }
    setByHand(byHand.filter((id) => id !== workout.id));
    const next = applyingBuild(draft, workout, rule, { easyEvery, from, miles });
    setPicked({ ...picked, [workout.id]: { rule, easyEvery, weeks: weeksOf(next, workout) } });
    setDraft(next);
  };
  const setEasy = (next: EasyEvery) => {
    let changed = draft;
    const kept: Record<string, Picked> = {};
    for (const workout of rows) {
      const rule = ruleOf(workout);
      if (rule.kind === 'add') {
        changed = applyingBuild(changed, workout, rule, { easyEvery: next, from, miles });
        kept[workout.id] = { rule, easyEvery: next, weeks: weeksOf(changed, workout) };
      } else {
        const entry = pickedFor(workout);
        if (entry) kept[workout.id] = entry;
      }
    }
    setPicked(kept);
    setDraft(labelingEasyWeeks(changed, next));
  };
  const anyBuilding = rows.some((workout) => ruleOf(workout).kind === 'add');
  const race = eventOf(state);
  const event = race && race.date >= draft.start && race.date <= lastDay ? race : null;
  const beside = block.layered ? besideBlock(draft, plan.schedule, plan.workouts) : [];
  return (
    <>
      {coach.save && <CoachBanner at={coach.save.at} onGood={coach.dismiss} onAsk={ask} />}
      <header className="block-head">
        <div>
          <p className="kicker">{blockPosition(block, today)}</p>
          <h2 id="block-title">{draft.name?.trim() || 'Your program'}</h2>
          <p className="muted">
            {shortDate(draft.start)} to {shortDate(lastDay)} · {rows.length} {rows.length === 1 ? 'workout' : 'workouts'} a week
            {event ? ` · for ${event.name} on ${shortDate(event.date)}` : ''}
            {draft.repeat ? ' · starts over when it ends' : ''}
          </p>
        </div>
        <div className="block-actions">
          {block.dirty && <button type="button" className="primary" disabled={!block.canSave} onClick={block.save}>Save changes</button>}
          {block.dirty && <button type="button" className="ghost" disabled={busy} onClick={block.discard}>Discard</button>}
          <button type="button" className="ghost" aria-expanded={asking} onClick={() => (asking ? setAsking(false) : ask())}>Ask your coach</button>
          <button type="button" className="ghost" aria-expanded={setup} onClick={() => setSetup(!setup)}>Change the setup</button>
          <button type="button" className="ghost danger" aria-expanded={ending} disabled={busy || !!block.problem} onClick={() => setEnding(!ending)}>End program</button>
        </div>
      </header>
      <BlockReview block={block} busy={busy} />
      {asking && <AskCoach program={draft} workouts={plan.workouts} thisWeek={block.thisWeek ?? null} accountId={accountId}
        unsaved={block.dirty} reload={reload} onClose={() => setAsking(false)} />}
      {setup && (
        <section className="panel block-setup-change" aria-labelledby="block-change-title">
          <h2 id="block-change-title">Change the setup</h2>
          <BlockSettings block={block} today={today} />
          <div className="form-actions">
            <button type="button" className="ghost" disabled={busy || draft.weeks.length >= MAX_PROGRAM_WEEKS}
              onClick={() => { const next = addingWeek(draft); if (next) setDraft(next); }}>Add a week</button>
            <button type="button" className="ghost" disabled={busy || draft.weeks.length <= 1}
              onClick={() => { const next = removingLastWeek(draft); if (next) setDraft(next); }}>Remove the last week</button>
          </div>
          {block.layered && <AddToBlock block={block} state={state} busy={busy} />}
          <label className="check">
            <input type="checkbox" checked={draft.repeat} disabled={busy} onChange={(e) => setDraft({ ...draft, repeat: e.target.checked })} />
            Start over at week 1 when it ends
          </label>
          <p className="muted fine">
            {draft.repeat
              ? `After week ${draft.weeks.length} the program starts over, until you end it.`
              : block.layered
                ? `After ${shortDate(lastDay)}, your repeating week continues. To keep a week from the program, choose End program and select the week.`
                : `After ${shortDate(lastDay)}, your repeating week resumes.`}
          </p>
          <div className="form-actions">
            <button type="button" className="ghost" onClick={() => setSetup(false)}>Done</button>
            <span className="muted fine">Nothing is saved until you choose Save changes.</span>
          </div>
        </section>
      )}
      {ending && <EndBlock block={block} busy={busy} onClose={() => setEnding(false)} />}
      {!block.layered && <SortBlock block={block} state={state} busy={busy} />}
      {lighterWeek != null && draft.weeks[lighterWeek]
        && <WeekAdjustment key={`${block.programId}:${lighterWeek}`} block={block} index={lighterWeek} workouts={plan.workouts} onClose={() => setLighterWeek(null)} />}

      <section className="panel block-weeks" aria-labelledby="block-weeks-title">
        <div className="block-weeks-head">
          <div>
            <h2 id="block-weeks-title">Week by week</h2>
            <p className="muted">Pick how each workout builds and its weeks fill in. Choose any week’s target to change just that week.</p>
          </div>
          {block.layered && (anyBuilding || easyEvery != null) && (
            <div className="setup-easy">
              <label htmlFor="block-easy">Easier week</label>
              <select id="block-easy" value={easyEvery ?? 0} disabled={busy} onChange={(e) => setEasy((Number(e.target.value) || null) as EasyEvery)}>
                {EASY_CHOICES.map((choice) => (
                  <option key={choice ?? 0} value={choice ?? 0} disabled={choice != null && draft.weeks.length < choice}>
                    {choice == null ? 'None' : `Every ${ordinal(choice)} week`}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="block-grid-wrap">
          <table className="block-table">
            <thead>
              <tr>
                <th scope="col">Workout</th>
                <th scope="col">Day</th>
                {block.layered && <th scope="col" className="block-col">Builds by</th>}
                {draft.weeks.map((week, index) => (
                  <WeekColumn key={index} block={block} index={index} today={today} onLighten={setLighterWeek} />
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((workout) => (
                <BlockRow key={workout.id} block={block} workout={workout} miles={miles} busy={busy} onTargets={openTargets}
                  rule={ruleOf(workout)} onRule={(rule) => setRule(workout, rule)} />
              ))}
              {rows.length === 0 && (
                <tr><td colSpan={draft.weeks.length + 3} className="muted">This program has no workouts yet. Choose Change the setup to add one.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {block.layered && (
          <p className="fine muted block-beside-line">
            {beside.length > 0
              ? <>Also in your repeating week · {listed(beside.map(({ workout, days }) => `${workout.name} (${daysLabel(days)})`))}. </>
              : <>No other workouts repeat each week. </>}
            <a href="#plan">Change in Schedule</a>
          </p>
        )}
      </section>

      {runFor && runWorkout && isPlannedRun(runSlot) && draft.weeks[runFor.index] && (
        <section id="block-run-week" className="block-run" aria-label={`${runWorkout.name}, week ${runFor.index + 1}`}>
          <WeekRun key={`${runWorkout.id}:${runFor.index}`} block={block} workout={runWorkout} slot={runSlot} index={runFor.index}
            miles={miles} busy={busy} onClose={() => setRunFor(null)} />
        </section>
      )}

      {targetsFor && (
        <TargetsByWeek key={targetsFor} initialWorkoutId={targetsFor} draft={draft}
          workouts={block.layered ? rows : workoutsInBlock(draft, plan.workouts)} onChange={setDraft}
          inputs={block.inputs} onInput={block.editInput} onReset={block.resetInputs} onClose={() => setTargetsFor(null)} />
      )}
      {block.dirty && (
        <div className="block-savebar" role="status">
          <span>Unsaved changes to your program.</span>
          <button type="button" className="primary" disabled={!block.canSave} onClick={block.save}>Save changes</button>
        </div>
      )}
    </>
  );
}

/** One week's column heading: its number, first day, label and tools. */
function WeekColumn({ block, index, today, onLighten }: { block: ActiveBlock; index: number; today: string; onLighten: (index: number) => void }) {
  const draft = block.draft;
  const week = draft.weeks[index]!;
  const monday = weekStart(draft, index);
  const now = block.thisWeek === index;
  const done = !draft.repeat && addDays(monday, 6) < today;
  return (
    <th scope="col" className={['block-week', now ? 'now' : '', done ? 'done' : ''].filter(Boolean).join(' ')}>
      <span className="kicker">Week {index + 1}{now ? ' · now' : ''}</span>
      <strong>{shortDate(monday).slice(5)}</strong>
      {week.label?.trim() ? <span className="muted">{week.label.trim()}</span> : done ? <span className="muted">Done</span> : null}
      <details className="week-menu">
        <summary>Edit week</summary>
        <div className="week-menu-body">
          <button type="button" className="ghost small" onClick={() => onLighten(index)}>Make week lighter</button>
          <input aria-label={`Week ${index + 1} label`} className="block-label" maxLength={40}
            value={week.label ?? ''} placeholder="Label, like Base or Easy"
            onChange={(e) => block.setDraft(relabeling(draft, index, e.target.value))} />
          {index < draft.weeks.length - 1 && (
            <>
              <button type="button" className="ghost small" onClick={() => block.setDraft(copyingDown(draft, index, 'next'))}
                title="Copy this week's days and targets to the next week">Copy to next week</button>
              <button type="button" className="ghost small" onClick={() => block.setDraft(copyingDown(draft, index, 'all'))}
                title="Copy this week's days and targets to every later week">Copy to all later weeks</button>
            </>
          )}
        </div>
      </details>
    </th>
  );
}

/** One block workout: its weekdays, and what each week asks of it. */
function BlockRow({ block, workout, miles, busy, onTargets, rule, onRule }: {
  block: ActiveBlock; workout: Workout; miles: boolean; busy: boolean; onTargets: (workout: Workout, index: number) => void;
  rule: BuildRule; onRule: (rule: BuildRule) => void;
}) {
  const draft = block.draft;
  const { days, varies } = blockDays(draft, workout.id);
  const detail = headlineName(workout, draft);
  const editable = hasWeekTargets(workout);
  const [daysOpen, setDaysOpen] = useState(false);
  const daysText = varies ? 'Varies' : daysLabel(days);
  // Days it is on in some weeks that are full in others.
  const crowded = fullDays(draft, workout.id, days);
  return (
    <>
      <tr>
        <th scope="row">
          <strong>{workout.name}</strong>
          {detail ? <small className="muted">{detail}</small> : null}
        </th>
        <td>
          {block.layered ? (
            <button type="button" className="day-pick" aria-expanded={daysOpen}
              aria-label={`${workout.name}: days, ${varies ? 'they differ by week' : daysText}. Change days`}
              onClick={() => setDaysOpen(!daysOpen)}>{daysText}</button>
          ) : <span>{daysText}</span>}
        </td>
        {block.layered && <td className="builds-cell"><BuildsBy workout={workout} rule={rule} miles={miles} disabled={busy} onChange={onRule} /></td>}
        {draft.weeks.map((_, index) => {
          const on = daysIn(draft, index, workout.id).length > 0;
          const text = on ? weekHeadline(workout, draft, index, miles) : '';
          const classes = ['block-cell', block.thisWeek === index ? 'now' : ''].filter(Boolean).join(' ');
          return (
            <td key={index} className={classes}>
              {!on ? <span className="muted">Not this week</span>
                : editable ? (
                  <button type="button" className="target" aria-label={`${workout.name}, week ${index + 1}: ${text || 'no target'}. Change targets`}
                    onClick={() => onTargets(workout, index)}>{text || 'Set a target'}</button>
                ) : <span className="muted">{text || 'As saved'}</span>}
            </td>
          );
        })}
      </tr>
      {block.layered && daysOpen && (
        <tr className="block-days-row">
          <td colSpan={draft.weeks.length + 3}>
            <fieldset className="block-days" disabled={busy}>
              <legend>{workout.name}: days in every week of the program</legend>
              <div className="block-day-toggles">
                {WEEKDAYS.map((day) => {
                  const on = days.includes(day);
                  // A change puts the workout on the same days in every week, so each of them needs room in each week.
                  const next = on ? days.filter((d) => d !== day) : [...days, day];
                  return (
                    <label key={day} className={on ? 'day-toggle on' : 'day-toggle'}>
                      <input type="checkbox" checked={on} aria-label={WEEKDAY_LABELS[day]}
                        disabled={next.length === 0 || fullDays(draft, workout.id, next).length > 0}
                        onChange={() => block.setDraft(placingOn(draft, workout.id, next))} />
                      <span aria-hidden="true">{WEEKDAY_LABELS[day].slice(0, 3)}</span>
                    </label>
                  );
                })}
                <button type="button" className="ghost small" onClick={() => setDaysOpen(false)}>Done</button>
                <button type="button" className="ghost small danger" disabled={busy} aria-label={`Remove ${workout.name} from the program`}
                  onClick={() => block.setDraft(removingFromBlock(draft, workout))}>Remove from program</button>
              </div>
              {varies && <p className="fine muted">The weeks differ now. A change here puts it on the same days in all of them.</p>}
              {crowded.length > 0 && <p role="status" className="fine muted">{crowded.map((day) => WEEKDAY_LABELS[day]).join(', ')} already {crowded.length === 1 ? 'has' : 'have'} five workouts in some weeks, so this can’t go there in every week. Untick {crowded.length === 1 ? 'it' : 'them'} to change the other days.</p>}
              {days.length === 1 && <p className="fine muted">To take it out of the program, choose Remove from program.</p>}
            </fieldset>
          </td>
        </tr>
      )}
    </>
  );
}

/** One week of a planned run: the steps that week asks for, kept in the
 * block's draft until Save changes. The workout's own steps never change. */
function WeekRun({ block, workout, slot, index, miles, busy, onClose }: {
  block: ActiveBlock; workout: Workout; slot: Slot; index: number; miles: boolean; busy: boolean; onClose: () => void;
}) {
  const targets = block.draft.weeks[index]?.targets?.[slot.id];
  return (
    <RunPlanEditor
      slot={applySlotTargets(slot, targets)}
      miles={miles}
      busy={busy}
      week={{ title: `${workout.name}, week ${index + 1}`, save: `Use for week ${index + 1}`, changed: targets?.run_steps !== undefined }}
      onCancel={onClose}
      onSave={(steps) => { block.setDraft(settingRunSteps(block.draft, index, slot, steps)); onClose(); }}
    />
  );
}

/** One more workout for the block. One the every-week row holds moves into
 * the block on its days; any other goes on the day chosen. */
function AddToBlock({ block, state, busy }: { block: ActiveBlock; state: StateResponse; busy: boolean }) {
  const plan = state.plan!;
  const [workoutId, setWorkoutId] = useState('');
  const [day, setDay] = useState<Weekday>('mon');
  const draft = block.draft;
  const inBlock = new Set(blockWorkouts(draft, plan.workouts).map((workout) => workout.id));
  const choices = [...liveWorkouts(plan.workouts).values()].filter((workout) => !inBlock.has(workout.id));
  const everyWeek = WEEKDAYS.filter((weekday) => !!workoutId && dayEntries(plan.schedule, weekday).includes(workoutId));
  const days = everyWeek.length > 0 ? everyWeek : [day];
  const full = !!workoutId && days.some((weekday) => dayFull(draft, weekday, workoutId));
  if (choices.length === 0) return null;
  return (
    <div className="block-add-row">
      <label className="visually-hidden" htmlFor="block-add-workout">Add a workout to the program</label>
      <select id="block-add-workout" value={workoutId} disabled={busy} onChange={(e) => setWorkoutId(e.target.value)}>
        <option value="">+ Add a workout to the program</option>
        {choices.map((workout) => <option key={workout.id} value={workout.id}>{workout.name}</option>)}
      </select>
      {workoutId && everyWeek.length === 0 && (
        <>
          <label className="visually-hidden" htmlFor="block-add-day">Day</label>
          <select id="block-add-day" value={day} disabled={busy} onChange={(e) => setDay(e.target.value as Weekday)}>
            {WEEKDAYS.map((weekday) => <option key={weekday} value={weekday}>{WEEKDAY_LABELS[weekday]}</option>)}
          </select>
        </>
      )}
      {workoutId && (
        <button type="button" className="ghost small" disabled={busy || full}
          onClick={() => { block.setDraft(addingToBlock(draft, workoutId, days)); setWorkoutId(''); }}>Add to program</button>
      )}
      {workoutId && everyWeek.length > 0 && (
        <p className="fine muted">Saving moves this workout from your repeating week to the program on the same days ({daysLabel(everyWeek)}).</p>
      )}
      {full && <p className="fine problem">That day already has five workouts in one of the weeks.</p>}
    </div>
  );
}

/** A block made before blocks kept their own workouts apart (or in the
 * iPhone app): say which workouts are the block's. */
function SortBlock({ block, state, busy }: { block: ActiveBlock; state: StateResponse; busy: boolean }) {
  const plan = state.plan!;
  const inBlock = workoutsInBlock(block.draft, plan.workouts).filter((workout) => !workout.one_time_date);
  const [picked, setPicked] = useState<string[]>(() => suggestedSorting(block.draft, plan.schedule, plan.workouts));
  return (
    <section className="panel block-sort" aria-labelledby="block-sort-title">
      <h2 id="block-sort-title">Which workouts belong to this program?</h2>
      <p>This program has its own schedule. Select the workouts you want to keep in the program. These leave your repeating week when you save. The other workouts follow your repeating week.</p>
      <fieldset className="block-picks" disabled={busy}>
        <legend className="visually-hidden">Workouts in this program</legend>
        {inBlock.map((workout) => {
          const ticked = picked.includes(workout.id);
          return (
            <label key={workout.id} className={ticked ? 'block-pick ticked' : 'block-pick'}>
              <input type="checkbox" checked={ticked}
                onChange={(e) => setPicked(e.target.checked ? [...picked, workout.id] : picked.filter((id) => id !== workout.id))} />
              <span><strong>{workout.name}</strong>
                <small className="muted">{daysLabel(blockDays(block.draft, workout.id).days)}{ticked ? '' : ' · every week'}</small></span>
            </label>
          );
        })}
      </fieldset>
      <button type="button" disabled={busy || picked.length === 0 || !!block.problem || block.needsReview}
        onClick={() => block.setDraft(sortingBlock(block.draft, picked, plan.workouts))}>Keep selected workouts in the program</button>
      {inBlock.some((workout) => !picked.includes(workout.id)
        && block.draft.weeks.some((week) => workout.exercises.some((slot) => week.targets?.[slot.id] !== undefined))) && (
        <p role="status" className="muted fine">Unselected workouts lose their weekly program targets and return to their saved targets.</p>
      )}
      <p className="muted fine">Nothing is saved until you choose Save changes.</p>
    </section>
  );
}

/** Ending the block: keep one of its weeks going every week, or leave only
 * what the member does every week. */
function EndBlock({ block, busy, onClose }: { block: ActiveBlock; busy: boolean; onClose: () => void }) {
  const weeks = block.saved.weeks.length;
  const [keep, setKeep] = useState(true);
  const [week, setWeek] = useState(block.thisWeek != null && block.thisWeek < weeks ? block.thisWeek : weeks - 1);
  const name = block.saved.name?.trim() || 'this program';
  return (
    <section className="panel block-ending" aria-labelledby="block-ending-title">
      <h2 id="block-ending-title">End {name}?</h2>
      <fieldset disabled={busy}>
        <legend className="visually-hidden">What happens to the program’s workouts</legend>
        <label className="check">
          <input type="radio" name="block-ending" checked={keep} onChange={() => setKeep(true)} />
          <span>Keep week{' '}
            <select aria-label="Week to keep going" value={week} onChange={(e) => { setWeek(Number(e.target.value)); setKeep(true); }}>
              {block.saved.weeks.map((_, index) => <option key={index} value={index}>{index + 1}</option>)}
            </select>{' '}going every week
            <small className="muted">Its workouts join your repeating week on the same days. Each workout saves the targets from that week.</small></span>
        </label>
        <label className="check">
          <input type="radio" name="block-ending" checked={!keep} onChange={() => setKeep(false)} />
          <span>Just end it
            <small className="muted">{block.layered || Array.isArray(block.saved.workout_ids)
              ? 'Your repeating week continues. The program’s workouts stay in Workouts.'
              : 'Your repeating week resumes.'}</small></span>
        </label>
      </fieldset>
      <p className="muted fine">Past workouts stay in your history either way.</p>
      {block.dirty && <p role="alert" className="problem">Save or discard your program changes first.</p>}
      <div className="form-actions">
        <button type="button" className="danger-fill" disabled={busy || block.dirty}
          onClick={() => { void block.end(keep ? week : null).then((ok) => { if (ok) onClose(); }); }}>End program</button>
        <button type="button" className="ghost" onClick={onClose}>Cancel</button>
      </div>
    </section>
  );
}

/**
 * How one workout builds: the same every week, a little more each week, or
 * set by hand. The amount is typed beside the choice.
 */
function BuildsBy({ workout, rule, miles, disabled, onChange }: {
  workout: Workout; rule: BuildRule; miles: boolean; disabled?: boolean; onChange: (rule: BuildRule) => void;
}) {
  const options = buildOptions(workout, miles);
  const option = rule.kind === 'add' ? options.find((entry) => entry.target === rule.target) : undefined;
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (rule.kind === 'add' && option ? String(Math.round((rule.amount / option.scale) * 100) / 100) : '');
  const value = rule.kind === 'add' ? `add:${rule.target}` : rule.kind;
  if (options.length === 0) {
    return <span className="muted">{workout.exercises.length === 0 ? 'An activity: the same every week' : 'The same every week'}</span>;
  }
  return (
    <span className="builds-by">
      <select aria-label={`${workout.name}: builds by`} title={buildLabel(rule, options)} value={value} disabled={disabled} onChange={(event) => {
        setText(null);
        const next = event.target.value;
        if (next === 'same' || next === 'manual') { onChange({ kind: next }); return; }
        const chosen = options.find((entry) => `add:${entry.target}` === next);
        if (chosen) onChange({ kind: 'add', target: chosen.target, amount: chosen.amount });
      }}>
        {options.map((entry) => <option key={entry.target} value={`add:${entry.target}`}>Add {entry.name} each week</option>)}
        <option value="same">The same every week</option>
        <option value="manual">I’ll set each week myself</option>
      </select>
      {rule.kind === 'add' && option && (
        <span className="builds-amount">
          <span aria-hidden="true">+</span>
          <input className="short" inputMode="decimal" aria-label={`${workout.name}: ${option.name} added each week, in ${option.unit}`} value={shown} disabled={disabled}
            onChange={(event) => {
              setText(event.target.value);
              const amount = Number(event.target.value.trim().replace(',', '.'));
              if (event.target.value.trim() && Number.isFinite(amount) && amount > 0) onChange({ kind: 'add', target: option.target, amount: amount * option.scale });
            }}
            onBlur={() => setText(null)} />
          <span className="muted">{option.unit} a week</span>
        </span>
      )}
    </span>
  );
}
