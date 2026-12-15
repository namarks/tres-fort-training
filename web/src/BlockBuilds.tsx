import { useState } from 'react';
import type { ActiveBlock } from './BlockEditor';
import {
  buildValue, climbs, EASY_CHOICES, labelingEasyWeeks, refilling, savedEasy, savedRoles, weekAim,
  type EasyEvery, type SavedBuild, type ToRule,
} from './blockBuild';
import { daysFrom, daysLabel, fullFrom, placingFrom, removingFromBlock, weekHeadline } from './blockLayers';
import { aimText, BuildBars, DayToggles, kindTag, RuleFields } from './BuildStep';
import type { Workout } from './model';

const ordinal = (n: number) => (n === 3 ? '3rd' : `${n}th`);

/**
 * How a running program builds (owner, 2026-12-15): each of its workouts as
 * one row, from what this week asks for to what the peak week asks for, read
 * from the saved weeks. Changing a row refills that workout from this week
 * on; the weeks already done keep what they asked for. Nothing is saved
 * until Save changes.
 */
export function HowItBuilds({ block, rows, builds, from, miles, busy }: {
  block: ActiveBlock; rows: readonly Workout[]; builds: ReadonlyMap<string, SavedBuild | null>;
  /** The week a change fills from (0-based): this week, or the first. */
  from: number; miles: boolean; busy: boolean;
}) {
  const { draft, setDraft } = block;
  const [open, setOpen] = useState<string | null>(null);
  const count = draft.weeks.length;
  const easyEvery = savedEasy(draft, from);
  const building = rows.some((workout) => { const read = builds.get(workout.id); return !!read && read.follows && climbs(read.rule); });
  // The weeks after this one are named again, and each workout that follows
  // its build is refilled to them. A workout set week by week is left alone.
  const setEasy = (next: EasyEvery) => {
    const named = labelingEasyWeeks(draft, next);
    let changed = { ...named, weeks: named.weeks.map((week, index) => (index <= from ? draft.weeks[index]! : week)) };
    for (const workout of rows) {
      const read = builds.get(workout.id);
      if (read && read.follows && climbs(read.rule)) changed = refilling(changed, workout, read.rule, from, miles);
    }
    setDraft(changed);
  };
  return (
    <section className="panel block-builds" aria-labelledby="block-builds-title">
      <div className="block-weeks-head">
        <div>
          <h2 id="block-builds-title">How it builds</h2>
          <p className="muted">
            {from > 0
              ? `A change refills that workout from week ${from + 1} on. The weeks already done keep what they asked for.`
              : 'A change refills every week of that workout.'}
          </p>
        </div>
        {(building || easyEvery != null) && from < count - 1 && (
          <div className="setup-easy">
            <label htmlFor="block-easy">Easier week</label>
            <select id="block-easy" value={easyEvery ?? 0} disabled={busy} onChange={(e) => setEasy((Number(e.target.value) || null) as EasyEvery)}>
              {EASY_CHOICES.map((choice) => (
                <option key={choice ?? 0} value={choice ?? 0} disabled={choice != null && count < choice}>
                  {choice == null ? 'None' : `Every ${ordinal(choice)} week`}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <div className="build-rows">
        {rows.map((workout) => (
          <BuildRow key={workout.id} block={block} workout={workout} read={builds.get(workout.id) ?? null} from={from} miles={miles} busy={busy}
            open={open === workout.id} onOpen={(next) => setOpen(next ? workout.id : null)} />
        ))}
        {rows.length === 0 && <p className="muted">This program has no workouts yet. Choose Change the setup to add one.</p>}
      </div>
    </section>
  );
}

/** One workout of a running program: its days, and where it goes from here. */
function BuildRow({ block, workout, read, from, miles, busy, open, onOpen }: {
  block: ActiveBlock; workout: Workout; read: SavedBuild | null; from: number; miles: boolean; busy: boolean;
  open: boolean; onOpen: (open: boolean) => void;
}) {
  const { draft, setDraft } = block;
  const count = draft.weeks.length;
  const last = from >= count - 1;
  const { days, varies } = daysFrom(draft, from, workout.id);
  const line = (program: typeof draft, index: number) => {
    const aim = aimText(weekAim(program, index, workout), miles);
    return `${weekHeadline(workout, program, index, miles) || 'As saved'}${aim ? ` at ${aim}` : ''}`;
  };
  const moves = !!read && climbs(read.rule);
  const across = !read ? (workout.exercises.length === 0 ? 'An activity: the same every week' : 'The same every week')
    : last ? `${line(draft, from)} this week`
      : !read.follows ? `${line(draft, from)} in week ${from + 1}, then set week by week`
        : moves ? `${line(draft, from)} → ${line(draft, read.peak)}` : `${line(draft, from)} every week`;
  const differs = read && read.follows && read.apart.length > 0
    ? `${read.apart.length} ${read.apart.length === 1 ? 'week differs' : 'weeks differ'}` : '';
  const roles = savedRoles(draft).slice(from);
  return (
    <section className={open ? 'build-row open' : 'build-row'} aria-label={workout.name}>
      <div className="build-row-head">
        <span className="build-kind">{kindTag(workout)}</span>
        <div className="build-name">
          <strong>{workout.name}</strong>
          <small className="muted">{varies ? 'Days vary by week' : daysLabel(days)}</small>
        </div>
        {!open && <span className="build-across">{across}{differs && <small className="muted"> · {differs}</small>}</span>}
        {!open && read && read.follows && moves && !last && (
          <BuildBars roles={roles.map((role, index) => (index === 0 ? 'build' : role))}
            values={roles.map((_, index) => buildValue(draft, from + index, workout, read.rule.target) ?? 0)} />
        )}
        {open
          ? <button type="button" className="ghost" disabled={busy} aria-expanded={true} onClick={() => onOpen(false)}>Done</button>
          : <button type="button" className="ghost" disabled={busy} aria-expanded={false} aria-label={`Change ${workout.name}`} onClick={() => onOpen(true)}>Change</button>}
      </div>
      {open && (
        <div className="build-fields">
          <div className="build-field">
            <span className="build-label">Days</span>
            <DayToggles label={`${workout.name}: days ${from > 0 ? `from week ${from + 1} on` : 'in every week of the program'}`}
              days={days} full={fullFrom(draft, from, workout.id)} disabled={busy}
              onChange={(next) => { if (next.length > 0) setDraft(placingFrom(draft, from, workout.id, next)); }} />
            <span className="muted build-count">{from > 0 ? `From week ${from + 1} on` : 'In every week'}</span>
          </div>
          {varies && <p className="muted build-note">The weeks differ now. A change here puts it on the same days in {from > 0 ? `every week from week ${from + 1}` : 'all of them'}.</p>}
          {days.length === 1 && <p className="muted build-note">A workout keeps at least one day. To take it out of the program, choose Remove from program.</p>}
          {read
            ? <Refill key={JSON.stringify(read.rule)} block={block} workout={workout} read={read} from={from} miles={miles} busy={busy} onFilled={() => onOpen(false)} />
            : <p className="muted build-note">{workout.exercises.length === 0
              ? 'An activity has no numbers to build, so it is the same every week.'
              : 'This workout has no numbers to build here. Choose it in a week below to change that week.'}</p>}
          <div className="form-actions">
            <button type="button" className="ghost danger" disabled={busy} aria-label={`Remove ${workout.name} from the program`}
              onClick={() => { onOpen(false); setDraft(removingFromBlock(draft, workout)); }}>Remove from program</button>
          </div>
        </div>
      )}
    </section>
  );
}

/** A start and a finish typed for one workout, shown as the weeks they
 * would fill, and written only when the member chooses to fill them. */
function Refill({ block, workout, read, from, miles, busy, onFilled }: {
  block: ActiveBlock; workout: Workout; read: SavedBuild; from: number; miles: boolean; busy: boolean; onFilled: () => void;
}) {
  const { draft, setDraft } = block;
  const [rule, setRule] = useState<ToRule>(read.rule);
  const count = draft.weeks.length;
  const roles = savedRoles(draft);
  const building = roles.slice(from).filter((role, index) => index === 0 || role === 'build').length;
  // Only what was typed is refilled; left as read, the weeks stand as they are.
  const filled = refilling(draft, workout, rule, from, miles, read);
  const changed = filled !== draft && JSON.stringify(filled) !== JSON.stringify(draft);
  const moves = climbs(rule);
  const span = from >= count - 1 ? `week ${count}` : `weeks ${from + 1} to ${count}`;
  return (
    <>
      <RuleFields workout={workout} rule={rule} miles={miles} busy={busy} peak={read.peak} building={building} onChange={setRule}
        from={from} now={block.thisWeek === from} startOf={(target) => buildValue(draft, from, workout, target)} />
      <ol className="build-weeks" aria-label={`${workout.name}, ${span} as they would be filled`}>
        {draft.weeks.map((_, index) => {
          if (index < from) return null;
          const light = index > from && roles[index] !== 'build';
          return (
            <li key={index} className={light && moves ? 'light' : undefined}>
              <span className="kicker">W{index + 1}</span>
              <strong>{weekHeadline(workout, filled, index, miles) || 'As saved'}</strong>
              {aimText(weekAim(filled, index, workout), miles) && <small>{aimText(weekAim(filled, index, workout), miles)}</small>}
              {light && moves && <small className="muted">{roles[index] === 'easy' ? 'easier' : 'event week'}</small>}
            </li>
          );
        })}
      </ol>
      {read.apart.length > 0 && (
        <p className="muted build-note">
          {read.apart.length === 1 ? `Week ${read.apart[0]! + 1} was set apart from this build.` : `${read.apart.length} weeks were set apart from this build.`} Filling replaces what {read.apart.length === 1 ? 'it holds' : 'they hold'}.
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="primary" disabled={busy || !changed}
          onClick={() => { setDraft(filled); onFilled(); }}>Fill {span}</button>
        <span className="muted fine">{from > 0 ? `Weeks 1 to ${from} keep what they asked for. ` : ''}Nothing is saved until you choose Save changes.</span>
      </div>
    </>
  );
}
