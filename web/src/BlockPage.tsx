import { useMemo, useState } from 'react';
import { addDays } from '../../src/calendarProjection';
import { dayEntries } from '../../src/programLayers';
import { WEEKDAYS, type Weekday } from '../../src/types';
import type { StateResponse } from './api';
import { BlockReview, BlockSettings, TargetsByWeek, useBlockEditor, type ActiveBlock } from './BlockEditor';
import { HowItBuilds } from './BlockBuilds';
import { backToBuild, buildChoices, buildingOnFrom, buildValue, readBuild, settingBuildValue, settingWeekPace } from './blockBuild';
import { BlockSetup, listed } from './BlockSetup';
import { AskCoach, CoachBanner, useCoachSave } from './CoachHandoff';
import { eventOf } from './event';
import {
  addingToBlock,
  besideBlock,
  blockDays,
  blockWorkouts,
  dayFull,
  daysLabel,
  hasWeekTargets,
  headlineSlot,
  isPlannedRun,
  placingInWeek,
  sortingBlock,
  suggestedSorting,
} from './blockLayers';
import { addingWeek, copyingDown, liveWorkouts, MAX_PROGRAM_WEEKS, relabeling, removingLastWeek, settingRunSteps, shortDate, weekStart, workoutsInBlock, type ProgramBody } from './blocks';
import { applySlotTargets } from '../../src/programTargets';
import { formatClock, localToday, WEEKDAY_LABELS, type Slot, type Workout } from './model';
import { ProgramCalendar, type WeekEditing } from './ProgramCalendar';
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
  // A change to how a workout builds fills from this week on; earlier weeks keep what they asked for.
  const from = block.thisWeek ?? 0;
  const draftKey = JSON.stringify(draft);
  // How each workout builds, read from the weeks as they stand.
  const builds = useMemo(
    () => new Map(rows.map((workout) => [workout.id, readBuild(draft, workout, miles, from)])),
    // The draft is a new object each render; its text says when it changed.
    [draftKey, plan.workouts, miles, from],
  );
  const race = eventOf(state);
  const event = race && race.date >= draft.start && race.date <= lastDay ? race : null;
  const beside = block.layered ? besideBlock(draft, plan.schedule, plan.workouts) : [];
  const done = (index: number) => !draft.repeat && addDays(weekStart(draft, index), 6) < today;
  const editing: WeekEditing = {
    fields: (workout, week) => buildChoices(workout, miles).map((option) => option.target).filter((target) => buildValue(draft, week, workout, target) != null),
    marked: (id, week) => { const read = builds.get(id); return !!read && read.follows && read.apart.includes(week); },
    mark: 'Set apart from how it builds',
    lazy: true,
    type: (workout, week, change) => setDraft('pace' in change
      ? settingWeekPace(draft, workout, week, change.pace) : settingBuildValue(draft, workout, change.target, week, change.amount)),
    ...(block.layered ? { days: (workout: Workout, week: number, days: Weekday[]) => setDraft(placingInWeek(draft, week, workout.id, days)) } : {}),
    rebuild: (workout, week) => setDraft(buildingOnFrom(draft, workout, week, miles)),
    reset: (workout, week) => setDraft(backToBuild(draft, workout, miles, from, week)),
    more: (workout, week) => hasWeekTargets(workout) ? (
      <button type="button" className="link week-editor-more" disabled={busy} onClick={() => openTargets(workout, week)}>
        {isPlannedRun(headlineSlot(workout, draft)) ? `Edit every step of week ${week + 1}’s run` : 'Set each exercise, week by week'}
      </button>
    ) : null,
  };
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
      {lighterWeek != null && draft.weeks[lighterWeek] && (
        <div id="block-lighter" className="block-run">
          <WeekAdjustment key={`${block.programId}:${lighterWeek}`} block={block} index={lighterWeek} workouts={plan.workouts} onClose={() => setLighterWeek(null)} />
        </div>
      )}

      {block.layered && <HowItBuilds block={block} rows={rows} builds={builds} from={from} miles={miles} busy={busy} />}

      <section className="panel block-weeks" aria-labelledby="block-weeks-title">
        <div className="block-weeks-head">
          <div>
            <h2 id="block-weeks-title">Week by week</h2>
            <p className="muted">Choose a workout in any week to change that week.</p>
          </div>
        </div>
        {rows.length === 0 && !block.layered
          ? <p className="muted">This program has no workouts yet.</p>
          : (
            <ProgramCalendar body={draft} live={block.layered ? [...liveWorkouts(plan.workouts).values()] : rows}
              usual={block.layered ? { week: plan.schedule.week, ...(plan.schedule.extras ? { extras: plan.schedule.extras } : {}) } : NO_WEEK}
              own={rows.map((workout) => workout.id)} editing={editing} miles={miles} busy={busy}
              event={event ? { name: event.name, date: event.date, goal: event.goal_time_s ? formatClock(event.goal_time_s) : '' } : null}
              now={block.thisWeek ?? null} done={done}
              weekTools={(index) => <WeekTools block={block} index={index} onLighten={(week) => { setLighterWeek(week); reveal('block-lighter'); }} />} />
          )}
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

const NO_WEEK = { week: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null } };

/** One week's own tools, opened from its date on the calendar: its label, a
 * lighter week, and a copy of it to the weeks after. */
function WeekTools({ block, index, onLighten }: { block: ActiveBlock; index: number; onLighten: (index: number) => void }) {
  const draft = block.draft;
  const week = draft.weeks[index]!;
  return (
    <div className="week-tools">
      <label className="build-input">
        <span className="build-label">Label</span>
        <input aria-label={`Week ${index + 1} label`} className="block-label" maxLength={40}
          value={week.label ?? ''} placeholder="Like Base or Easy"
          onChange={(e) => block.setDraft(relabeling(draft, index, e.target.value))} />
      </label>
      <button type="button" className="ghost small" onClick={() => onLighten(index)}>Make week lighter</button>
      {index < draft.weeks.length - 1 && (
        <>
          <button type="button" className="ghost small" onClick={() => block.setDraft(copyingDown(draft, index, 'next'))}
            title="Copy this week's days and targets to the next week">Copy to next week</button>
          <button type="button" className="ghost small" onClick={() => block.setDraft(copyingDown(draft, index, 'all'))}
            title="Copy this week's days and targets to every later week">Copy to all later weeks</button>
        </>
      )}
    </div>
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
