import { Fragment, useState } from 'react';
import { addDays } from '../../src/calendarProjection';
import { dayEntries } from '../../src/programLayers';
import { RUN_STEP_LIMITS } from '../../src/runSteps';
import { WEEKDAYS, type Weekday } from '../../src/types';
import { amountText, buildChoices, buildValue, EASY_LABEL, EVENT_LABEL, paceMiddle, parseAmount, weekAim, type ToRule } from './blockBuild';
import { daysIn, daysLabel, MAX_DAY_WORKOUTS, shortHours, weekHeadline, weekRunning } from './blockLayers';
import { shortDate, weekStart, type ProgramBody } from './blocks';
import { aimText, DayToggles, TypedField } from './BuildStep';
import { describeDistance, WEEKDAY_LABELS, type Workout } from './model';
import { withoutWeekEdits, withWeekEdit, type WeekEdit } from './programmingDrafts';
import { paceText, parsePace } from './runPlan';

const METERS_PER_MILE = 1609.344;

/**
 * Step 3 of starting a program: every week of it as a calendar, weeks down
 * and weekdays across, with what repeats every week shown quietly beside the
 * program's own workouts. Choosing a workout opens that week of it: its
 * number, a run's pace, and the days it is on that week. A change is for
 * that week, or the weeks after build on from it. Nothing here is saved
 * until Start program.
 */
export function ProgramCalendar({ body, usual, live, rules, edits, event, miles, busy, onEdits }: {
  /** The program as it would be saved: only its own workouts. */
  body: ProgramBody;
  /** The repeating week it starts beside. */
  usual: ProgramBody['weeks'][number];
  live: readonly Workout[];
  rules: ReadonlyMap<string, ToRule | { kind: 'same' }>;
  edits: readonly WeekEdit[];
  event: { name: string; date: string; goal: string } | null;
  miles: boolean;
  busy: boolean;
  onEdits: (edits: WeekEdit[]) => void;
}) {
  const [editing, setEditing] = useState<{ workout: string; week: number } | null>(null);
  const own = new Set(body.workout_ids ?? []);
  const known = (id: string) => live.find((workout) => workout.id === id);
  const totals = body.weeks.map((_, index) => weekRunning(body, index, live));
  const first = totals.find((total) => total !== null);
  const charted = !!first && totals.every((total) => total === null || total.kind === first.kind);
  const amountOf = (index: number) => { const total = totals[index]; return !total ? 0 : total.kind === 'time' ? total.seconds : total.meters; };
  const most = Math.max(...totals.map((_, index) => amountOf(index)), 1);
  const changed = (workout: string, week: number) => edits.some((edit) => edit.workout === workout && edit.week === week);
  const columns = charted ? 'program-cal charted' : 'program-cal';
  const open = editing && editing.week < body.weeks.length ? known(editing.workout) : undefined;

  return (
    <>
      <p className="cal-legend">
        <span><i className="own" aria-hidden="true" />In the program</span>
        <span><i className="beside" aria-hidden="true" />Every week</span>
        <span><i className="dot" aria-hidden="true" />Changed by you</span>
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
            return (
              <Fragment key={index}>
                <div className="cal-row" role="row">
                  <div className="cal-week" role="rowheader">
                    <span className="kicker">Week {index + 1}</span>
                    <strong>{shortDate(monday).slice(5)}</strong>
                    {week.label && <span className={week.label === EASY_LABEL || week.label === EVENT_LABEL ? 'cal-pill' : 'cal-pill own'}>{week.label}</span>}
                    {[...own].filter((id) => !!known(id) && daysIn(body, index, id).length === 0).map((id) => (
                      <button key={id} type="button" className="link small" disabled={busy} aria-label={`${known(id)!.name} is skipped in week ${index + 1}. Change this week`}
                        onClick={() => setEditing({ workout: id, week: index })}>{known(id)!.name} skipped</button>
                    ))}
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
                          const dot = changed(id, index);
                          return (
                            <button key={id} type="button" className={isOpen ? 'cal-card on' : 'cal-card'} disabled={busy} aria-expanded={isOpen}
                              aria-label={`${workout.name}, week ${index + 1}, ${WEEKDAY_LABELS[day]}: ${headline || 'as saved'}${target ? `, ${target}` : ''}.${dot ? ' Changed by you.' : ''} Change this week`}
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
                {open && editing!.week === index && (
                  <div className="cal-row editing" role="row">
                    <div role="cell" className="cal-editor">
                      <WeekEditor key={`${editing!.workout}:${index}`} workout={open} index={index} body={body} rule={rules.get(open.id) ?? { kind: 'same' }}
                        edits={edits} miles={miles} busy={busy} onEdits={onEdits} onDone={() => setEditing(null)} />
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

/** One week of one workout: its number, a run's pace, and its days that week. */
function WeekEditor({ workout, index, body, rule, edits, miles, busy, onEdits, onDone }: {
  workout: Workout; index: number; body: ProgramBody; rule: ToRule | { kind: 'same' }; edits: readonly WeekEdit[];
  miles: boolean; busy: boolean; onEdits: (edits: WeekEdit[]) => void; onDone: () => void;
}) {
  const typed = edits.find((edit): edit is Extract<WeekEdit, { kind: 'value' }> => edit.kind === 'value' && edit.workout === workout.id && edit.week === index);
  const [onward, setOnward] = useState(typed?.onward ?? false);
  const option = rule.kind === 'to' ? buildChoices(workout, miles).find((entry) => entry.target === rule.target) : undefined;
  const amount = rule.kind === 'to' ? buildValue(body, index, workout, rule.target) : null;
  const aim = weekAim(body, index, workout);
  const days = daysIn(body, index, workout.id);
  const last = index === body.weeks.length - 1;
  const perUnit = miles ? METERS_PER_MILE / 1000 : 1;
  const unit = miles ? 'mi' : 'km';
  const week = `week ${index + 1}`;
  const full = WEEKDAYS.filter((day) => dayEntries(body.weeks[index]!, day).length >= MAX_DAY_WORKOUTS);
  const setValue = (patch: { amount?: number; pace?: number }, scope = onward) => {
    if (rule.kind !== 'to') return;
    onEdits(withWeekEdit(edits, { kind: 'value', workout: workout.id, week: index, target: rule.target,
      ...(typed?.amount !== undefined ? { amount: typed.amount } : {}), ...(typed?.pace !== undefined ? { pace: typed.pace } : {}), ...patch, onward: scope }));
  };
  const scope = (next: boolean) => {
    setOnward(next);
    if (typed) setValue({}, next);
  };
  const unitText = option ? (option.counted ? option.name : option.unit) : '';
  const name = option ? ({ reps: 'Reps', load: 'Load', sets: 'Sets', time: 'Time', repeats: 'Repeats', run_time: 'Time', run_distance: 'Distance' } as Record<string, string>)[option.target] ?? 'Amount' : '';
  const builds = rule.kind === 'to' && rule.shape !== 'mine' && (rule.start !== rule.finish || (rule.aim?.type === 'pace' && rule.aim.start !== rule.aim.finish));
  return (
    <section className="week-editor" aria-label={`${workout.name}, ${week}`}>
      <header>
        <h3>{workout.name}</h3>
        <span className="muted">Week {index + 1} · {days.length > 0 ? daysLabel(days) : 'not this week'}</span>
      </header>
      <div className="week-editor-fields">
        {option && amount != null && (
          <label className="build-input">
            <span className="build-label">{name}</span>
            <TypedField label={`${workout.name}, ${week}: ${name.toLowerCase()}, in ${unitText}`} shown={amountText(option, amount)} disabled={busy}
              commit={(text) => { const value = parseAmount(option, text); if (value == null) return false; setValue({ amount: value }); return true; }} />
            <span className="muted">{unitText}</span>
          </label>
        )}
        {rule.kind === 'to' && aim?.type === 'pace' && (
          <label className="build-input">
            <span className="build-label">Pace</span>
            <TypedField mode="text" label={`${workout.name}, ${week}: pace, per ${unit}`} shown={paceText(paceMiddle(aim), miles)} disabled={busy}
              commit={(text) => {
                const seconds = parsePace(text);
                const pace = seconds == null ? null : seconds / perUnit;
                const { min, max } = RUN_STEP_LIMITS.paceSecondsPerKm;
                if (pace == null || pace < min || pace > max) return false;
                setValue({ pace });
                return true;
              }} />
            <span className="muted">/{unit}</span>
          </label>
        )}
        {rule.kind === 'to' && aim?.type === 'heart_rate' && <span className="muted">{aimText(aim, miles)} every week</span>}
        {rule.kind === 'same' && <span className="muted">The same every week.</span>}
      </div>
      {rule.kind === 'to' && option && amount != null && !last && (
        <fieldset className="week-editor-scope" disabled={busy}>
          <legend className="visually-hidden">Which weeks this changes</legend>
          <label><input type="radio" name="week-scope" checked={!onward} onChange={() => scope(false)} />Week {index + 1} only</label>
          <label><input type="radio" name="week-scope" checked={onward} onChange={() => scope(true)} />
            {builds ? `Week ${index + 1}, and the weeks after build on from it` : `Week ${index + 1} and every week after`}</label>
        </fieldset>
      )}
      <div className="build-field">
        <span className="build-label">Days in week {index + 1}</span>
        <DayToggles label={`${workout.name}: days in ${week}`} days={days} full={full} disabled={busy}
          onChange={(next: Weekday[]) => onEdits(withWeekEdit(edits, { kind: 'days', workout: workout.id, week: index, days: next }))} />
        {days.length === 0 && <span className="muted">Skipped this week</span>}
      </div>
      {workout.exercises.filter((slot) => !slot.is_warmup).length > 1 && option && (
        <p className="muted build-note">The other exercises change by the same amount. After the program starts, each exercise and every step of a run can be set week by week.</p>
      )}
      <div className="form-actions">
        <button type="button" className="ghost" disabled={busy} onClick={onDone}>Done</button>
        {edits.some((edit) => edit.workout === workout.id && edit.week === index) && (
          <button type="button" className="link" disabled={busy} onClick={() => { setOnward(false); onEdits(withoutWeekEdits(edits, workout.id, index)); }}>Back to how it builds</button>
        )}
      </div>
    </section>
  );
}
