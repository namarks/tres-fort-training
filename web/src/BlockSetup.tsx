import { useMemo, useState, type KeyboardEvent } from 'react';
import { addDays } from '../../src/calendarProjection';
import { dayEntries } from '../../src/programLayers';
import { WEEKDAYS, type Weekday } from '../../src/types';
import { planWrites, type StateResponse } from './api';
import { weeksToEvent } from './blockBuild';
import { MAX_DAY_WORKOUTS, trimmedSchedule } from './blockLayers';
import { liveWorkouts, MAX_PROGRAM_WEEKS, shortDate, startChoices } from './blocks';
import { BuildStep } from './BuildStep';
import { CoachDraft } from './CoachHandoff';
import { clockText } from './coachPrompt';
import { DISCIPLINES, DISTANCE_PRESETS, draftKind, eventDraft, eventFromDraft, eventOf, planBlocks, type EventDraft } from './event';
import { WEEKDAY_LABELS } from './model';
import { ProgramCalendar, setupEditing } from './ProgramCalendar';
import {
  isNewBlockDraft, NEW_BLOCK_DOCUMENT, newBlockDraft, setupBlockRequest, setupRows, setupRules, setupWeeks, validBlockWeeks, type NewBlockDraft,
} from './programmingDrafts';
import { useEditorDraft } from './useEditorDraft';
import type { Catalog, Write } from './WorkoutEditor';
import './setup.css';

const STEPS = ['Goal', 'Build', 'Check each week'] as const;
type Step = 1 | 2 | 3;

const sameJSON = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** "Soccer", "Soccer and Core", "Soccer, Core and Yoga". */
export const listed = (names: readonly string[]) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * Starting a block, one question at a time (owner, 2026-11-17: "the user
 * needs to be walked through more clearly how to set it up"): what it is
 * for, what it builds from a start to a finish (owner, 2026-12-15), and
 * every week of it to check and change. An event is the first question, so
 * nothing leaves the Plan page. Nothing is saved until Start program; the
 * draft is kept in this browser.
 */
export function BlockSetup({ state, write, busy, today, accountId, catalog, miles, reload, onCancel }: {
  state: StateResponse;
  write: Write;
  busy: boolean;
  today: string;
  accountId: string;
  catalog: Catalog;
  miles: boolean;
  /** Reads the plan again, for a program an AI app saved meanwhile. */
  reload: () => Promise<void>;
  onCancel?: () => void;
}) {
  const plan = state.plan!;
  const version = plan.version;
  const choices = useMemo(() => startChoices(today), [today]);
  const retained = useEditorDraft<NewBlockDraft>({ accountId, planId: plan.id, documentId: NEW_BLOCK_DOCUMENT }, isNewBlockDraft);
  const live = useMemo(() => [...liveWorkouts(plan.workouts).values()], [plan.workouts]);
  const race = eventOf(state);
  const upcoming = race && race.date >= today ? race : null;
  const fresh = useMemo<NewBlockDraft>(() => ({
    ...newBlockDraft(plan.schedule, plan.workouts, choices[0]!),
    step: 1, purpose: upcoming ? 'event' : 'weeks', event: eventDraft(upcoming, miles),
  }), [plan.schedule, plan.workouts, choices, upcoming, miles]);
  const stored = retained.record?.value;
  // A draft from before the guided setup opens at its first step with its choices kept.
  const draft: NewBlockDraft = stored ? { ...stored, step: stored.step ?? 1, purpose: stored.purpose ?? 'weeks', event: stored.event ?? fresh.event } : fresh;
  const step = draft.step as Step;
  // The build step's other way through: the member's AI app drafts the program.
  const coaching = step === 2 && !!draft.coach?.open;
  const event = draft.event as EventDraft;
  const kind = draftKind(event);
  const exists = !!planBlocks(state).program;
  // The plan moved on, but only a different every-week row is worth a second look.
  const needsReview = !!retained.record && retained.record.version !== version && !sameJSON(draft.source, fresh.source);
  const change = (patch: Partial<NewBlockDraft>) => retained.save({ ...draft, ...patch }, retained.record?.version ?? version);

  const starts = choices.includes(draft.start) ? choices : [draft.start, ...choices];
  const week = draft.source.weeks[0]!;
  const rows = setupRows(draft, live);
  const nameOf = (id: string) => live.find((workout) => workout.id === id)?.name ?? draft.workoutNames[id] ?? 'Workout';
  const usualOn = (day: Weekday) => dayEntries(week, day).filter((id) => live.some((workout) => workout.id === id));
  const ownOn = (day: Weekday) => rows.filter((row) => row.days.includes(day)).map((row) => row.id);
  const besideOn = (day: Weekday) => usualOn(day).filter((id) => !rows.some((row) => row.id === id));
  const besideIds = WEEKDAYS.flatMap(besideOn).filter((id, index, all) => all.indexOf(id) === index);
  const overfull = WEEKDAYS.filter((day) => ownOn(day).length > MAX_DAY_WORKOUTS);
  const dayless = rows.filter((row) => row.days.length === 0);

  const weeks = setupWeeks(draft);
  const summary = [draft.purpose === 'event' ? [event.name.trim(), /^\d{4}-\d{2}-\d{2}$/.test(event.date) ? shortDate(event.date) : ''].filter(Boolean).join(' · ') : draft.name.trim(),
    weeks != null ? `${weeks} ${weeks === 1 ? 'week' : 'weeks'} from ${shortDate(draft.start)}` : ''].filter(Boolean).join(' · ');
  const eventResult = draft.purpose === 'event' ? eventFromDraft(event, race) : null;
  const stepOneProblem = draft.purpose === 'event'
    ? (eventResult && 'error' in eventResult ? eventResult.error
      : weeksToEvent(draft.start, event.date) == null
        ? (event.date < draft.start ? 'The event is before the program starts. Pick a later date or an earlier start.'
          : `A program can be up to ${MAX_PROGRAM_WEEKS} weeks. Pick a later start, or a set number of weeks.`)
        : null)
    : validBlockWeeks(draft.weeks) ? null : `Enter between 1 and ${MAX_PROGRAM_WEEKS} whole weeks.`;
  const stepTwoProblem = rows.length === 0 ? 'Put at least one workout in the program.'
    : dayless.length > 0 ? `Pick at least one day for ${listed(dayless.map((row) => nameOf(row.id)))}.`
    : overfull.length > 0 ? `${overfull.map((day) => WEEKDAY_LABELS[day]).join(', ')} ${overfull.length === 1 ? 'has' : 'have'} more than ${MAX_DAY_WORKOUTS} workouts in the program. Take one off.`
      : null;
  const body = stepOneProblem || stepTwoProblem ? null : setupBlockRequest(draft, live, miles);
  const [tried, setTried] = useState(false);
  const go = (next: Step) => { setTried(false); change({ step: next }); };
  const forward = () => {
    const problem = step === 1 ? stepOneProblem : stepTwoProblem;
    if (problem) { setTried(true); return; }
    go((step + 1) as Step);
  };

  const cancel = () => {
    if (retained.record && !window.confirm('Discard your unfinished program?')) return;
    retained.clear(); onCancel?.();
  };
  // The Add box holds a form of its own (a run's steps), so the setup is
  // not a form: Enter in a field goes on, as a form's would.
  const onEnter = (keyEvent: KeyboardEvent) => {
    const target = keyEvent.target as HTMLElement;
    if (keyEvent.key !== 'Enter' || target.tagName !== 'INPUT' || target.closest('.add-box')) return;
    keyEvent.preventDefault();
    if (step !== 3) forward();
  };
  const submit = async () => {
    if (step !== 3) { forward(); return; }
    if (!body || busy || needsReview || exists || retained.unreadable) { setTried(true); return; }
    const schedule = plan.schedule;
    const saving = eventResult && 'race' in eventResult && !sameJSON(eventResult.race, race) ? eventResult.race : null;
    // The reviewed week is the one on screen, so the draft is saved at this version.
    const captured = retained.save(draft, version);
    await write(async (at) => {
      if (at.planId !== plan.id || at.accountId !== accountId || at.version !== captured.version) throw new Error('draft_version_changed');
      let next = at;
      if (saving) {
        const saved = await planWrites.setEvent(saving, at);
        if (!Number.isSafeInteger(saved?.version)) throw new Error('unreadable_event_receipt');
        next = { ...at, version: saved.version as number };
      }
      await planWrites.setProgram(body, next, trimmedSchedule(schedule, body.workout_ids));
      // Acknowledgement retires only this revision, even if the refresh fails.
      if (retained.clear(captured)) onCancel?.();
    });
  };

  if (retained.unreadable) return (
    <section className="panel" role="alert">
      <p>This browser’s new program draft could not be read. No change has been sent.</p>
      <button type="button" onClick={() => retained.clear()}>Discard unreadable new program draft</button>
    </section>
  );

  // The program the member asked their AI app for is saved: the draft it was
  // asked from has done its work, and the program itself is below.
  if (exists && draft.coach?.copiedAt !== undefined) return (
    <section className="coach-waiting saved" role="status" aria-label="Your draft">
      <div>
        <strong>A program was saved after you copied the prompt at {clockText(draft.coach.copiedAt)}</strong>
        <span className="muted">It is below. The draft you started here was not used.</span>
      </div>
      <button type="button" className="ghost" disabled={busy} onClick={() => { retained.clear(); onCancel?.(); }}>Discard my draft</button>
    </section>
  );

  const dayDescription = (value: NewBlockDraft, day: Weekday) => {
    const source = value.source.weeks[0]!;
    const ids = [source.week[day], ...(source.extras?.[day] ?? [])].filter((id): id is string => !!id);
    return ids.map((id) => value.workoutNames[id] ?? 'Unavailable workout').join(' + ') || 'Rest';
  };
  return (
    <section className={step === 3 ? 'block-setup panel wide' : 'block-setup panel'} aria-labelledby="block-new-title">
      <ol className="setup-steps" aria-label="Steps">
        {STEPS.map((label, index) => {
          const number = (index + 1) as Step;
          const state = number === step ? 'on' : number < step ? 'done' : '';
          return (
            <li key={label} className={state} aria-current={number === step ? 'step' : undefined}>
              {number < step
                ? <button type="button" className="link" disabled={busy} onClick={() => go(number)}><i aria-hidden="true">✓</i>{label}<span className="visually-hidden"> (done, go back)</span></button>
                : <span><i aria-hidden="true">{number}</i>{label}</span>}
            </li>
          );
        })}
      </ol>
      {exists && <p role="alert" className="problem">A program was saved since you started. Your draft cannot replace it. Discard this draft to edit the saved program.</p>}
      {needsReview && !exists && (
        <section className="panel" aria-label="Review new program draft">
          <h3>Review your week</h3>
          <p>Your repeating week changed since you began. We kept your choices. Review the changes before continuing.</p>
          <div className="block-grid-wrap"><table><thead><tr><th>Day</th><th>Before</th><th>Now</th></tr></thead>
            <tbody>{WEEKDAYS.map((day) => <tr key={day}><th scope="row">{WEEKDAY_LABELS[day]}</th><td>{dayDescription(draft, day)}</td><td>{dayDescription(fresh, day)}</td></tr>)}</tbody></table></div>
          <button type="button" className="ghost" disabled={busy} onClick={() => {
            const now = fresh.source.weeks[0]!;
            // The program keeps its workouts and their days; only what repeats beside it is read again.
            retained.save({ ...draft, rows, source: fresh.source, workoutNames: fresh.workoutNames,
              picked: (draft.picked ?? []).filter((id) => WEEKDAYS.some((day) => now.week[day] === id || (now.extras?.[day] ?? []).includes(id))) }, version);
          }}>Use the week as it is now</button>
        </section>
      )}

      <div className="setup-body" onKeyDown={onEnter}>
        {step === 1 && (
          <>
            <h2 id="block-new-title">What are you training for?</h2>
            <p className="setup-lead">Set a finish date or choose a duration. Your schedule stays the same until you start the program.</p>
            <fieldset className="setup-options" disabled={busy}>
              <legend className="visually-hidden">Program goal</legend>
              <div className={draft.purpose === 'event' ? 'setup-option on' : 'setup-option'}>
                <label className="setup-option-head">
                  <input type="radio" name="block-purpose" checked={draft.purpose === 'event'} onChange={() => change({ purpose: 'event' })} />
                  <span><strong>An event or a date</strong>
                    <small className="muted">The program ends the week of your race, test day or season opener.</small></span>
                </label>
                {draft.purpose === 'event' && (
                  <>
                    <div className="field-row">
                      <div className="field grow">
                        <label htmlFor="block-event-name">What</label>
                        <input id="block-event-name" value={event.name} maxLength={100} placeholder="Turkey Trot 5k"
                          onChange={(e) => change({ event: { ...event, name: e.target.value } })} />
                      </div>
                      <div className="field">
                        <label htmlFor="block-event-type">Type</label>
                        <select id="block-event-type" value={event.discipline} onChange={(e) => change({ event: { ...event, discipline: e.target.value, distanceChoice: '' } })}>
                          {DISCIPLINES.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                          <option value="other">Something else</option>
                        </select>
                      </div>
                      {event.discipline === 'other' && (
                        <div className="field">
                          <label htmlFor="block-event-other">What kind</label>
                          <input id="block-event-other" value={event.otherDiscipline} maxLength={40} placeholder="Biathlon"
                            onChange={(e) => change({ event: { ...event, otherDiscipline: e.target.value } })} />
                        </div>
                      )}
                      {kind && (
                        <div className="field">
                          <label htmlFor="block-event-distance">Distance (optional)</label>
                          <select id="block-event-distance" value={event.distanceChoice}
                            onChange={(e) => change({ event: { ...event, distanceChoice: e.target.value } })}>
                            <option value="">Not set</option>
                            {DISTANCE_PRESETS[kind].map((preset) => <option key={preset.label} value={preset.label}>{preset.label}</option>)}
                            {(event.distanceChoice === 'custom' || event.distanceChoice === 'text') && <option value={event.distanceChoice}>As saved</option>}
                          </select>
                        </div>
                      )}
                      <div className="field">
                        <label htmlFor="block-event-date">When</label>
                        <input id="block-event-date" type="date" min={today} value={event.date}
                          onChange={(e) => change({ event: { ...event, date: e.target.value } })} />
                      </div>
                      <div className="field">
                        <label htmlFor="block-event-goal">Goal time (optional)</label>
                        <input id="block-event-goal" className="short" value={event.goal} placeholder="18:00" inputMode="numeric"
                          onChange={(e) => change({ event: { ...event, goal: e.target.value } })} />
                      </div>
                    </div>
                    <p className="fine muted" role="status">
                      {weeks != null
                        ? `That is ${weeks} ${weeks === 1 ? 'week' : 'weeks'} from ${shortDate(draft.start)}. You can also see the event in Progress → Event.`
                        : 'The event date sets the length of your program.'}
                    </p>
                  </>
                )}
              </div>
              <div className={draft.purpose === 'weeks' ? 'setup-option on' : 'setup-option'}>
                <label className="setup-option-head">
                  <input type="radio" name="block-purpose" checked={draft.purpose === 'weeks'} onChange={() => change({ purpose: 'weeks' })} />
                  <span><strong>A set number of weeks</strong>
                    <small className="muted">No date in mind. Pick how long, and add an event later if one comes up.</small></span>
                </label>
                {draft.purpose === 'weeks' && (
                  <div className="field-row">
                    <div className="field">
                      <label htmlFor="block-new-weeks">Weeks</label>
                      <input id="block-new-weeks" className="short" type="number" min={1} max={MAX_PROGRAM_WEEKS} value={draft.weeks}
                        onChange={(e) => change({ weeks: e.target.value })} />
                    </div>
                  </div>
                )}
              </div>
            </fieldset>
            <div className="field-row">
              <div className="field">
                <label htmlFor="block-new-start">Starts</label>
                <select id="block-new-start" value={draft.start} disabled={busy} onChange={(e) => change({ start: e.target.value })}>
                  {starts.map((monday) => <option key={monday} value={monday}>{monday === choices[0] ? `This week · ${shortDate(monday)}` : monday === choices[1] ? `Next week · ${shortDate(monday)}` : shortDate(monday)}</option>)}
                </select>
              </div>
              <div className="field grow">
                <label htmlFor="block-new-name">Name (optional)</label>
                <input id="block-new-name" value={draft.name} maxLength={60} disabled={busy} placeholder={draft.purpose === 'event' && event.name.trim() ? event.name.trim() : 'Spring build'}
                  onChange={(e) => change({ name: e.target.value })} />
              </div>
            </div>
            {tried && stepOneProblem && <p role="alert" className="problem">{stepOneProblem}</p>}
          </>
        )}

        {step === 2 && (weeks == null
          ? <p role="alert" className="problem">{stepOneProblem ?? 'Go back and finish the first step.'}</p>
          : (
            <>
              {WEEKDAYS.map((day) => {
                const own = ownOn(day);
                const skipped = besideOn(day).slice(Math.max(0, MAX_DAY_WORKOUTS - own.length));
                return skipped.length > 0 && <p key={day} role="status" className="problem">
                  {WEEKDAY_LABELS[day]} fits {MAX_DAY_WORKOUTS} workouts. During the program, there’s no room for {skipped.map(nameOf).join(', ')} on this day.
                </p>;
              })}
              {coaching
                ? <CoachDraft draft={draft} change={change} live={live} miles={miles} accountId={accountId} busy={busy || exists} reload={reload} />
                : (
                  <BuildStep state={state} accountId={accountId} catalog={catalog} write={write} busy={busy} miles={miles}
                    draft={draft} change={change} live={live} weeks={weeks} summary={summary}
                    coach={(
                      <p className="coach-entry">
                        <span>Rather describe it than fill it in?</span>
                        <button type="button" className="ghost small" disabled={busy}
                          onClick={() => change({ coach: { words: draft.coach?.words ?? '', ...(draft.coach?.copiedAt !== undefined ? { copiedAt: draft.coach.copiedAt } : {}), open: true } })}>
                          Have your coach draft it</button>
                        <span className="muted fine">Optional. Your AI app fills in the weeks, and you check them here.</span>
                      </p>
                    )} />
                )}
              {tried && !coaching && stepTwoProblem && <p role="alert" className="problem">{stepTwoProblem}</p>}
            </>
          ))}

        {step === 3 && (
          <>
            <h2 id="block-new-title">Check each week</h2>
            <p className="setup-lead">This is the whole program. Select any workout to change that week, or go back to change how it builds.</p>
            {!body ? <p role="alert" className="problem">{stepOneProblem ?? stepTwoProblem ?? 'Go back and finish the earlier steps.'}</p> : (
              <>
                <ProgramCalendar body={body} usual={week} live={live}
                  editing={setupEditing(setupRules(draft, live, miles), draft.edits ?? [], (edits) => change({ edits }))}
                  event={draft.purpose === 'event' ? { name: event.name.trim(), date: event.date, goal: event.goal.trim() } : null}
                  miles={miles} busy={busy} />
                <p className="fine muted">
                  Starts {shortDate(draft.start)}{weeks != null ? ` and ends ${shortDate(addDays(draft.start, weeks * 7 - 1))}` : ''}.
                  {besideIds.length > 0 ? ` ${listed(besideIds.map(nameOf))} ${besideIds.length === 1 ? 'carries' : 'carry'} on every week.` : ''}
                </p>
              </>
            )}
            {tried && !body && <p role="alert" className="problem">Finish the earlier steps to start the program.</p>}
          </>
        )}

        <div className="form-actions">
          {step === 3
            ? <button type="button" className="primary" disabled={busy || !body || needsReview || exists} onClick={() => { void submit(); }}>Start program</button>
            : !coaching && <button type="button" className="primary" disabled={busy || needsReview || exists} onClick={forward}>Continue</button>}
          {step > 1 && <button type="button" className="ghost" disabled={busy} onClick={() => go((step - 1) as Step)}>Back</button>}
          <button type="button" className="ghost" disabled={busy} onClick={cancel}>{retained.record ? 'Discard this program' : 'Cancel'}</button>
          {step === 1 && retained.record && <span className="muted fine">Kept in this browser until you start or discard it.</span>}
          {step === 2 && !coaching && (
            <span className="muted fine">{rows.length} {rows.length === 1 ? 'workout' : 'workouts'} in the program
              {besideIds.length > 0 ? ` · ${besideIds.length} ${besideIds.length === 1 ? 'stays' : 'stay'} the same every week` : ''}</span>
          )}
        </div>
      </div>
    </section>
  );
}
