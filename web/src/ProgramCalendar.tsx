import { Fragment, useState, type ReactNode } from 'react';
import { addDays } from '../../src/calendarProjection';
import { dayEntries } from '../../src/programLayers';
import { RUN_STEP_LIMITS } from '../../src/runSteps';
import { WEEKDAYS, type Weekday } from '../../src/types';
import { amountText, buildChoices, buildValue, EASY_LABEL, EVENT_LABEL, paceMiddle, parseAmount, weekAim, type BuildTarget, type ToRule } from './blockBuild';
import { daysIn, daysLabel, MAX_DAY_WORKOUTS, shortHours, weekHeadline, weekRunning } from './blockLayers';
import { shortDate, weekStart, type ProgramBody } from './blocks';
import { aimText, DayToggles, TypedField } from './BuildStep';
import { describeDistance, WEEKDAY_LABELS, type Workout } from './model';
import { withoutWeekEdits, withWeekEdit, type WeekEdit } from './programmingDrafts';
import { paceText, parsePace } from './runPlan';

const METERS_PER_MILE = 1609.344;
const TARGET_NAMES: Record<BuildTarget, string> = { reps: 'Reps', load: 'Load', sets: 'Sets', time: 'Time', repeats: 'Repeats', run_time: 'Time', run_distance: 'Distance' };

/** What choosing a workout's week on the calendar can change, and how. A new
 * program keeps each change beside its rules until it starts; a running one
 * writes it into its draft. */
export interface WeekEditing {
  /** The numbers one week of this workout can type, in the order shown. */
  fields(workout: Workout, week: number): BuildTarget[];
  /** Whether that week stands apart from how the workout builds. */
  marked(workoutId: string, week: number): boolean;
  /** How a marked week is named: "Changed by you". */
  mark: string;
  /** One week's number or pace as typed. `onward` is the scope chosen where `scope` offers one. */
  type(workout: Workout, week: number, change: { target: BuildTarget; amount: number } | { pace: number }, onward: boolean): void;
  /** Pass each value on only once its field is left: for changes that build on the last one. */
  lazy?: boolean;
  /** One week's days; left out where a week's days can't be changed. */
  days?(workout: Workout, week: number, days: Weekday[]): void;
  /** A new program: whether the weeks after build on from a typed week. */
  scope?: {
    of(workoutId: string, week: number): boolean | undefined;
    set(workout: Workout, week: number, onward: boolean): void;
    /** Whether the workout's rule moves from week to week. */
    builds(workout: Workout): boolean;
  };
  /** A running program: the weeks after built on from this one, once. */
  rebuild?(workout: Workout, week: number): void;
  /** A marked week put back to how the workout builds. */
  reset?(workout: Workout, week: number): void;
  /** More that can be opened for this week of the workout. */
  more?(workout: Workout, week: number): ReactNode;
}

/** The calendar's changes for a program that hasn't started: each is kept
 * with the draft's hand changes and laid over what the rules fill. */
export function setupEditing(
  rules: ReadonlyMap<string, ToRule | { kind: 'same' }>, edits: readonly WeekEdit[], onEdits: (edits: WeekEdit[]) => void,
): WeekEditing {
  const typed = (workout: string, week: number) =>
    edits.find((edit): edit is Extract<WeekEdit, { kind: 'value' }> => edit.kind === 'value' && edit.workout === workout && edit.week === week);
  const value = (workout: Workout, week: number, patch: { amount?: number; pace?: number }, onward: boolean) => {
    const rule = rules.get(workout.id);
    if (rule?.kind !== 'to') return;
    const had = typed(workout.id, week);
    onEdits(withWeekEdit(edits, { kind: 'value', workout: workout.id, week, target: rule.target,
      ...(had?.amount !== undefined ? { amount: had.amount } : {}), ...(had?.pace !== undefined ? { pace: had.pace } : {}), ...patch, onward }));
  };
  return {
    fields: (workout) => { const rule = rules.get(workout.id); return rule?.kind === 'to' ? [rule.target] : []; },
    marked: (workout, week) => edits.some((edit) => edit.workout === workout && edit.week === week),
    mark: 'Changed by you',
    type: (workout, week, change, onward) => value(workout, week, 'pace' in change ? { pace: change.pace } : { amount: change.amount }, onward),
    days: (workout, week, days) => onEdits(withWeekEdit(edits, { kind: 'days', workout: workout.id, week, days })),
    scope: {
      of: (workout, week) => typed(workout, week)?.onward,
      set: (workout, week, onward) => { if (typed(workout.id, week)) value(workout, week, {}, onward); },
      builds: (workout) => {
        const rule = rules.get(workout.id);
        return rule?.kind === 'to' && rule.shape !== 'mine' && (rule.start !== rule.finish || (rule.aim?.type === 'pace' && rule.aim.start !== rule.aim.finish));
      },
    },
    reset: (workout, week) => onEdits(withoutWeekEdits(edits, workout.id, week)),
  };
}

/**
 * Every week of a program as a calendar, weeks down and weekdays across,
 * with what repeats every week shown quietly beside the program's own
 * workouts. Choosing a workout opens that week of it: its numbers, a run's
 * pace, and the days it is on that week. Step 3 of starting a program, where
 * nothing is saved until Start program, and the Training program tab of one
 * that is running, where this week is marked and finished weeks are dimmed.
 */
export function ProgramCalendar({ body, usual, live, own: ownIds, editing: edits, event, miles, busy, now = null, done, weekTools }: {
  /** The program as it would be saved: only its own workouts. */
  body: ProgramBody;
  /** The repeating week it sits beside. */
  usual: ProgramBody['weeks'][number];
  live: readonly Workout[];
  /** The program's own workouts, where it doesn't list them. */
  own?: readonly string[];
  editing: WeekEditing;
  event: { name: string; date: string; goal: string } | null;
  miles: boolean;
  busy: boolean;
  /** The week today is in (0-based), in a program that is running. */
  now?: number | null;
  done?: (index: number) => boolean;
  /** One week's own tools: its label, a lighter week, a copy to later weeks. */
  weekTools?: (index: number) => ReactNode;
}) {
  const [editing, setEditing] = useState<{ workout: string; week: number } | null>(null);
  const [tools, setTools] = useState<number | null>(null);
  const own = new Set(ownIds ?? body.workout_ids ?? []);
  const known = (id: string) => live.find((workout) => workout.id === id);
  const totals = body.weeks.map((_, index) => weekRunning(body, index, live));
  const first = totals.find((total) => total !== null);
  const charted = !!first && totals.every((total) => total === null || total.kind === first.kind);
  const amountOf = (index: number) => { const total = totals[index]; return !total ? 0 : total.kind === 'time' ? total.seconds : total.meters; };
  const most = Math.max(...totals.map((_, index) => amountOf(index)), 1);
  const columns = charted ? 'program-cal charted' : 'program-cal';
  const open = editing && editing.week < body.weeks.length ? known(editing.workout) : undefined;

  return (
    <>
      <p className="cal-legend">
        <span><i className="own" aria-hidden="true" />In the program</span>
        <span><i className="beside" aria-hidden="true" />Every week</span>
        <span><i className="dot" aria-hidden="true" />{edits.mark}</span>
        {body.weeks.some((_, index) => [...own].some((id) => { const workout = known(id); return !!workout && weekAim(body, index, workout)?.type === 'pace'; }))
          && <span>Paces are per {miles ? 'mile' : 'kilometer'}</span>}
      </p>
      <div className="block-grid-wrap cal-wrap">
        <div className={columns} role="table" aria-label="The program, week by week">
          <div className="cal-row head" role="row">
            <div role="columnheader">Week</div>
            {WEEKDAYS.map((day) => <div key={day} role="columnheader">{WEEKDAY_LABELS[day].slice(0, 3)}</div>)}
            {charted && <div role="columnheader">Running</div>}
          </div>
          {body.weeks.map((week, index) => {
            const monday = weekStart(body, index);
            const current = now === index;
            const past = !current && !!done?.(index);
            return (
              <Fragment key={index}>
                <div className={['cal-row', current ? 'now' : '', past ? 'done' : ''].filter(Boolean).join(' ')} role="row">
                  <div className="cal-week" role="rowheader">
                    <span className="kicker">Week {index + 1}{current ? ' · now' : ''}</span>
                    <strong>{shortDate(monday).slice(5)}</strong>
                    {week.label?.trim()
                      ? <span className={week.label === EASY_LABEL || week.label === EVENT_LABEL ? 'cal-pill' : 'cal-pill own'}>{week.label.trim()}</span>
                      : past ? <span className="muted cal-done">Done</span> : null}
                    {[...own].filter((id) => !!known(id) && daysIn(body, index, id).length === 0).map((id) => (
                      <button key={id} type="button" className="link small" disabled={busy} aria-label={`${known(id)!.name} is skipped in week ${index + 1}. Change this week`}
                        onClick={() => setEditing({ workout: id, week: index })}>{known(id)!.name} skipped</button>
                    ))}
                    {weekTools && (
                      <button type="button" className="link small" disabled={busy} aria-expanded={tools === index} aria-label={`Edit week ${index + 1}`}
                        onClick={() => setTools(tools === index ? null : index)}>Edit week</button>
                    )}
                  </div>
                  {WEEKDAYS.map((day, dayIndex) => {
                    const date = addDays(monday, dayIndex);
                    const mine = dayEntries(week, day).filter((id) => own.has(id));
                    const standing = dayEntries(usual, day).filter((id) => !own.has(id) && !!known(id)).slice(0, Math.max(0, MAX_DAY_WORKOUTS - mine.length));
                    const shown = event?.date === date || standing.length > 0 || mine.some((id) => !!known(id));
                    return (
                      <div key={day} className={shown ? 'cal-day' : 'cal-day empty'} role="cell">
                        <span className="cal-dayname" aria-hidden="true">{WEEKDAY_LABELS[day].slice(0, 3)}</span>
                        {mine.map((id) => {
                          const workout = known(id);
                          if (!workout) return null;
                          const headline = weekHeadline(workout, body, index, miles);
                          const aim = weekAim(body, index, workout);
                          const target = aim?.type === 'pace' ? paceText(paceMiddle(aim), miles) : aimText(aim, miles);
                          const isOpen = editing?.workout === id && editing.week === index;
                          const dot = edits.marked(id, index);
                          return (
                            <button key={id} type="button" className={isOpen ? 'cal-card on' : 'cal-card'} disabled={busy} aria-expanded={isOpen}
                              aria-label={`${workout.name}, week ${index + 1}, ${WEEKDAY_LABELS[day]}: ${headline || 'as saved'}${target ? `, ${target}` : ''}.${dot ? ` ${edits.mark}.` : ''} Change this week`}
                              onClick={() => setEditing(isOpen ? null : { workout: id, week: index })}>
                              <strong>{workout.name}</strong>
                              {(headline || target) && <span className="cal-value">{headline && <span>{headline}</span>}{target && <span>{target}</span>}</span>}
                              {dot && <i className="cal-dot" aria-hidden="true" />}
                            </button>
                          );
                        })}
                        {standing.map((id) => <span key={id} className="cal-beside">{known(id)!.name}</span>)}
                        {event && event.date === date && (
                          <span className="cal-event"><strong>{event.name || 'Your event'}</strong>{event.goal && <small>goal {event.goal}</small>}</span>
                        )}
                      </div>
                    );
                  })}
                  {charted && (
                    <div className="cal-total" role="cell">
                      {totals[index] && (
                        <>
                          <span className="cal-dayname" aria-hidden="true">Running</span>
                          <span className="cal-value">{totals[index]!.kind === 'time' ? shortHours(amountOf(index)) : describeDistance(amountOf(index), miles)}</span>
                          <span className={week.label === EASY_LABEL || week.label === EVENT_LABEL ? 'cal-track light' : 'cal-track'} aria-hidden="true">
                            <span style={{ width: `${Math.round(100 * amountOf(index) / most)}%` }} />
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
                {weekTools && tools === index && (
                  <div className="cal-row editing" role="row">
                    <div role="cell" className="cal-editor">
                      <section className="week-editor" aria-label={`Week ${index + 1}`}>
                        <header>
                          <h3>Week {index + 1}</h3>
                          <span className="muted">{shortDate(monday)} to {shortDate(addDays(monday, 6))}</span>
                        </header>
                        {weekTools(index)}
                        <div className="form-actions">
                          <button type="button" className="ghost" disabled={busy} onClick={() => setTools(null)}>Done</button>
                        </div>
                      </section>
                    </div>
                  </div>
                )}
                {open && editing!.week === index && (
                  <div className="cal-row editing" role="row">
                    <div role="cell" className="cal-editor">
                      <WeekEditor key={`${editing!.workout}:${index}`} workout={open} index={index} body={body} edits={edits}
                        miles={miles} busy={busy} onDone={() => setEditing(null)} />
                    </div>
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
      </div>
    </>
  );
}

/** One week of one workout: its numbers, a run's pace, and its days that week. */
function WeekEditor({ workout, index, body, edits, miles, busy, onDone }: {
  workout: Workout; index: number; body: ProgramBody; edits: WeekEditing; miles: boolean; busy: boolean; onDone: () => void;
}) {
  const [onward, setOnward] = useState(edits.scope?.of(workout.id, index) ?? false);
  const choices = buildChoices(workout, miles);
  const fields = edits.fields(workout, index).flatMap((target) => {
    const option = choices.find((entry) => entry.target === target);
    const amount = buildValue(body, index, workout, target);
    return option && amount != null ? [{ option, amount }] : [];
  });
  const aim = weekAim(body, index, workout);
  const days = daysIn(body, index, workout.id);
  const last = index === body.weeks.length - 1;
  const perUnit = miles ? METERS_PER_MILE / 1000 : 1;
  const unit = miles ? 'mi' : 'km';
  const week = `week ${index + 1}`;
  const full = WEEKDAYS.filter((day) => dayEntries(body.weeks[index]!, day).length >= MAX_DAY_WORKOUTS);
  const scope = (next: boolean) => {
    setOnward(next);
    edits.scope?.set(workout, index, next);
  };
  const more = edits.more?.(workout, index);
  return (
    <section className="week-editor" aria-label={`${workout.name}, ${week}`}>
      <header>
        <h3>{workout.name}</h3>
        <span className="muted">Week {index + 1} · {days.length > 0 ? daysLabel(days) : 'not this week'}</span>
      </header>
      <div className="week-editor-fields">
        {fields.map(({ option, amount }) => {
          const name = TARGET_NAMES[option.target];
          const unitText = option.counted ? option.name : option.unit;
          return (
            <label key={option.target} className="build-input">
              <span className="build-label">{name}</span>
              <TypedField lazy={edits.lazy} label={`${workout.name}, ${week}: ${name.toLowerCase()}, in ${unitText}`} shown={amountText(option, amount)} disabled={busy}
                commit={(text) => { const value = parseAmount(option, text); if (value == null) return false; edits.type(workout, index, { target: option.target, amount: value }, onward); return true; }} />
              <span className="muted">{unitText}</span>
            </label>
          );
        })}
        {fields.length > 0 && aim?.type === 'pace' && (
          <label className="build-input">
            <span className="build-label">Pace</span>
            <TypedField lazy={edits.lazy} mode="text" label={`${workout.name}, ${week}: pace, per ${unit}`} shown={paceText(paceMiddle(aim), miles)} disabled={busy}
              commit={(text) => {
                const seconds = parsePace(text);
                const pace = seconds == null ? null : seconds / perUnit;
                const { min, max } = RUN_STEP_LIMITS.paceSecondsPerKm;
                if (pace == null || pace < min || pace > max) return false;
                edits.type(workout, index, { pace }, onward);
                return true;
              }} />
            <span className="muted">/{unit}</span>
          </label>
        )}
        {fields.length > 0 && aim?.type === 'heart_rate' && <span className="muted">{aimText(aim, miles)}{edits.scope ? ' every week' : ''}</span>}
        {fields.length === 0 && <span className="muted">{edits.scope ? 'The same every week.' : 'This week has no numbers to change here.'}</span>}
      </div>
      {edits.scope && fields.length > 0 && !last && (
        <fieldset className="week-editor-scope" disabled={busy}>
          <legend className="visually-hidden">Which weeks this changes</legend>
          <label><input type="radio" name="week-scope" checked={!onward} onChange={() => scope(false)} />Week {index + 1} only</label>
          <label><input type="radio" name="week-scope" checked={onward} onChange={() => scope(true)} />
            {edits.scope.builds(workout) ? `Week ${index + 1}, and the weeks after build on from it` : `Week ${index + 1} and every week after`}</label>
        </fieldset>
      )}
      {edits.rebuild && fields.length > 0 && !last && (
        <div className="week-editor-onward">
          <button type="button" className="ghost" disabled={busy} onClick={() => edits.rebuild!(workout, index)}>
            Build weeks {index + 2} to {body.weeks.length} on from this week
          </button>
          <span className="muted fine">A change here is for week {index + 1} only until you choose this.</span>
        </div>
      )}
      {edits.days ? (
        <div className="build-field">
          <span className="build-label">Days in week {index + 1}</span>
          <DayToggles label={`${workout.name}: days in ${week}`} days={days} full={full} disabled={busy}
            onChange={(next: Weekday[]) => edits.days!(workout, index, next)} />
          {days.length === 0 && <span className="muted">Skipped this week</span>}
        </div>
      ) : null}
      {more}
      {!more && edits.scope && workout.exercises.filter((slot) => !slot.is_warmup).length > 1 && fields.length > 0 && (
        <p className="muted build-note">The other exercises change by the same amount. After the program starts, each exercise and every step of a run can be set week by week.</p>
      )}
      {more && workout.exercises.filter((slot) => !slot.is_warmup).length > 1 && fields.length > 0 && (
        <p className="muted build-note">Typed for the first exercise. The other exercises change by the same amount.</p>
      )}
      <div className="form-actions">
        <button type="button" className="ghost" disabled={busy} onClick={onDone}>Done</button>
        {edits.reset && edits.marked(workout.id, index) && (
          <button type="button" className="link" disabled={busy} onClick={() => { setOnward(false); edits.reset!(workout, index); }}>Back to how it builds</button>
        )}
      </div>
    </section>
  );
}
