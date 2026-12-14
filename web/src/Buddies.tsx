import { useEffect, useRef, useState } from 'react';
import {
  BUDDY_NUDGES, BUDDY_REPLIES, DEFAULT_BUDDY_SETTINGS,
  type BuddyCandidate, type BuddyPair, type BuddyUpdate,
} from '../../src/buddies';
import { formatScheduleTime } from './model';
import { whenText } from './connections';
import { canReply, wantsPush, type Buddies } from './useBuddies';
import './buddies.css';

export { useBuddies } from './useBuddies';

export function BuddiesLink({ current, attention }: { current: boolean; attention: number }) {
  return <a className="buddies-link" href="#buddies" aria-current={current ? 'page' : undefined}
    aria-label="Buddies" aria-describedby={attention ? 'buddy-count' : undefined}>
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round">
      <circle cx="9" cy="8" r="4" />
      <path d="M2 20a7 7 0 0 1 14 0m0-16a4 4 0 0 1 0 8m2 2a6 6 0 0 1 4 6" />
    </svg>
    Buddies
    {attention > 0 && <span id="buddy-count">{attention}<span className="visually-hidden"> awaiting a response</span></span>}
  </a>;
}

function firstName(name: string) {
  return name.trim().split(/\s+/)[0];
}

function Avatar({ name }: { name: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('');
  return <span aria-hidden="true" className="buddy-avatar">{initials.toUpperCase()}</span>;
}

function BuddyStatus({ buddies }: { buddies: Buddies }) {
  const { status, notice } = buddies;
  return <>
    {notice && <p role={notice.kind === 'done' ? 'status' : 'alert'} className="buddy-status">{notice.text}</p>}
    {status === 'loading' && !buddies.data && <p role="status" className="muted">Loading buddies…</p>}
    {status === 'saving' && <p role="status" className="muted">Sending…</p>}
    {status === 'unconfirmed' && <div role="alert" className="buddy-status buddy-row">
      <span className="buddy-grow">We couldn’t confirm the last action. Retry it safely without sending it twice.</span>
      <button type="button" className="ghost" onClick={buddies.retry}>Retry same action</button>
    </div>}
    {status === 'unavailable' && <p role="status">Buddies isn’t available for this account right now.</p>}
    {status === 'error' && <p role="alert">Couldn’t load your buddies. Refresh to see their latest updates.</p>}
  </>;
}

function checkInTime(hour: number) {
  return formatScheduleTime(String(hour).padStart(2, '0') + ':00');
}

const checks = [
  ['missed', 'The morning after I miss a workout'],
  ['upcoming', 'When I have a workout after a miss'],
  ['finished', 'When I finish a workout'],
  ['names', 'Include the workout name'],
] as const;

/** A request and later updates carry the complete, explicitly reviewed sharing choices. */
function Sharing({ buddies, person, close }: {
  buddies: Buddies; person: BuddyPair | BuddyCandidate; close: () => void;
}) {
  const invite = !('settings' in person);
  const [settings, setSettings] = useState(invite ? DEFAULT_BUDDY_SETTINGS : person.settings);
  const name = firstName(person.name);
  const busy = buddies.status !== 'ready';
  async function send() {
    const ok = await buddies.act(invite
      ? { action: 'request', buddy_id: person.id, settings }
      : { action: 'settings', pair_id: person.id, expected: person.settings, settings });
    if (ok) close();
  }
  return <div className="buddy-stack">
    <h3>{invite ? 'Ask ' + person.name + ' to be your buddy?' : 'When should ' + name + ' hear from you?'}</h3>
    <p className="buddy-note">{invite ? 'If they accept, ' : ''}{name} can see your planned workout status and weekly count.
    </p>
    <fieldset disabled={busy} className="buddy-options">
      <legend className="visually-hidden">Updates for {name}</legend>
      {checks.map(([key, label]) => <label key={key}>
        <input type="checkbox" checked={settings[key]} onChange={e => setSettings({ ...settings, [key]: e.target.checked })} />
        {invite && key === 'names' ? 'Include workout names' : label}
      </label>)}
      <label>Alert time
        <select aria-label="Alert time" value={settings.hour} onChange={e => setSettings({ ...settings, hour: Number(e.target.value) })}>
          {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{checkInTime(hour)}</option>)}
        </select>
        <span className="buddy-note">Your local time</span>
      </label>
    </fieldset>
    <p className="buddy-note">{settings.names ? 'Workout names and status' : 'Workout status only'}.
      {' '}{name} also gets an update if you finish after a push that day.</p>
    <div className="buddy-row">
      <button type="button" className="primary" disabled={busy} onClick={send}>{invite ? 'Send request' : 'Save sharing'}</button>
      <button type="button" className="buddy-link" onClick={close}>Cancel</button>
    </div>
  </div>;
}

function Invite({ buddies, close }: { buddies: Buddies; close: () => void }) {
  const [id, choose] = useState<string>();
  const picker = useRef<HTMLElement>(null);
  useEffect(() => {
    const heading = picker.current?.querySelector('h3');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'nearest' });
  }, [id]);
  const candidates = buddies.data!.candidates;
  const person = candidates.find(candidate => candidate.id === id);
  return <section ref={picker} className="buddy-pane buddy-stack">
    {person ? <Sharing key={person.id} buddies={buddies} person={person} close={close} /> : <>
      <h3>Choose a group member</h3>
      {candidates.length === 0 && <p className="buddy-note">No eligible group members right now. You can ask someone from a private group you share.</p>}
      {candidates.map(candidate => <div key={candidate.id} className="buddy-row buddy-lined">
        <Avatar name={candidate.name} />
        <div className="buddy-grow"><strong>{candidate.name}</strong><p className="buddy-note">{candidate.groups.join(' · ')}</p></div>
        <button type="button" className="ghost" onClick={() => choose(candidate.id)} aria-label={'Choose ' + candidate.name}>Choose</button>
      </div>)}
      <button type="button" className="buddy-link" onClick={close}>Cancel</button>
    </>}
  </section>;
}

type PairProps = { buddies: Buddies; pair: BuddyPair };

function Pending({ buddies, pair }: PairProps) {
  const incoming = pair.role === 'buddy';
  const disabled = buddies.status !== 'ready';
  return <article className="buddy-pane buddy-row">
    <Avatar name={pair.name} />
    <div className="buddy-grow">
      <h3>{pair.name}{incoming ? ' asked you to be their buddy' : ''}</h3>
      <p className="buddy-note">{incoming
        ? 'If you accept, you’ll see their workout status' + (pair.settings.names ? ' and workout names.' : '.')
        : 'Request pending · ' + (pair.settings.names ? 'Workout names and status' : 'Workout status only') + ' after acceptance'}</p>
    </div>
    {incoming ? <>
      <button type="button" className="primary" disabled={disabled} onClick={() => buddies.act({ action: 'accept', pair_id: pair.id })}>Accept</button>
      <button type="button" className="ghost" disabled={disabled} onClick={() => buddies.act({ action: 'decline', pair_id: pair.id })}>Decline</button>
    </> : <button type="button" className="buddy-link" disabled={disabled} onClick={() => buddies.act({ action: 'cancel', pair_id: pair.id })}>Cancel request</button>}
  </article>;
}

function EndPair({ buddies, pair }: PairProps) {
  const [confirm, setConfirm] = useState(false);
  return confirm ? <div className="buddy-row">
    <span className="buddy-grow">{pair.role === 'member' ? 'Stop sharing your workout updates with ' : 'Stop supporting '}{pair.name}?</span>
    <button type="button" className="ghost danger" disabled={buddies.status !== 'ready'}
      onClick={() => buddies.act({ action: 'end', pair_id: pair.id })}>Confirm end</button>
    <button type="button" className="buddy-link" onClick={() => setConfirm(false)}>Cancel</button>
  </div> : <button type="button" className="buddy-link" onClick={() => setConfirm(true)}>End pairing</button>;
}

function Replies({ buddies, pair }: PairProps) {
  const updates = buddies.data!.updates.filter(update => update.pair_id === pair.id && update.kind === 'nudge');
  const waiting = updates.filter(update => canReply(pair, update));
  const latest = updates[0];
  if (!waiting.length) return latest?.reply && latest.day === pair.calendar?.date
    ? <p className="buddy-note">{pair.name} · “{latest.message}” · You replied “{latest.reply}”</p> : null;

  return <div className="buddy-stack">
    {waiting.map(update => <div className="buddy-stack buddy-lined" key={update.id}>
      <div><p className="buddy-note">{pair.name} · {whenText(update.created_at)}</p><strong>{update.message}</strong></div>
      <div className="buddy-row">
        {BUDDY_REPLIES.map(message => <button type="button" className="ghost" key={message} disabled={buddies.status !== 'ready'}
          onClick={() => buddies.act({ action: 'reply', pair_id: pair.id, day: update.day, nudge_id: update.id, message })}>
          {message}
        </button>)}
      </div>
    </div>)}
    <p className="buddy-note">Your reply leaves your schedule unchanged.
      {pair.settings.missed && ' “Not today” marks a missed workout as skipped in your buddy’s update.'}</p>
  </div>;
}

function MyBuddy({ buddies, pair }: PairProps) {
  const [sharing, setSharing] = useState(false);
  return <article className="buddy-pane buddy-stack">
    <div className="buddy-row">
      <Avatar name={pair.name} />
      <div className="buddy-grow"><h3>{pair.name}</h3>
        <p className="buddy-note">{pair.settings.names ? 'Workout names and status' : 'Workout status only'}</p>
      </div>
      <button type="button" className="buddy-link" aria-expanded={sharing} onClick={() => setSharing(!sharing)}>Sharing</button>
    </div>
    {sharing && <div className="buddy-lined">
      <Sharing key={JSON.stringify(pair.settings)} person={pair} buddies={buddies} close={() => setSharing(false)} />
    </div>}
    <Replies buddies={buddies} pair={pair} />
    <div className="buddy-row buddy-lined">
      <a href="#plan" className="buddy-link">Today’s workout <span aria-hidden="true">→</span></a>
      <EndPair buddies={buddies} pair={pair} />
    </div>
  </article>;
}

function updateText(update: BuddyUpdate): string {
  switch (update.kind) {
    case 'request': return 'asked you to be their buddy.';
    case 'accepted': return 'accepted your request.';
    case 'declined': return 'declined your request.';
    case 'ended': return 'ended your pairing.';
    case 'ask': return 'asked for a push.';
    case 'nudge': return 'sent “' + update.message + '”' + (update.reply ? ' · You replied “' + update.reply + '”' : '');
    case 'reply': return 'replied “' + update.message + '”';
    case 'missed': return 'missed a workout.';
    case 'skipped': return 'skipped a workout.';
    case 'upcoming': return 'has a workout coming up.';
    case 'missed_upcoming': return 'missed a workout and has another one coming up.';
    case 'finished': return 'finished a workout.';
  }
}

function todayLabel(pair: BuddyPair) {
  const day = pair.calendar?.today;
  const workout = pair.settings.names && day?.name ? day.name : 'Workout';
  switch (day?.status) {
    case 'planned': return workout + ' planned today.';
    case 'done': return workout + ' done today.';
    case 'skipped': return workout + ' skipped today.';
    default: return 'No workout update for today.';
  }
}

function Support({ buddies, pair }: PairProps) {
  const { calendar, nudges_today: sent } = pair;
  if (!calendar) return null;
  const asked = wantsPush(pair);
  const last = buddies.data!.updates.find(update => update.pair_id === pair.id);
  const buttons = <div className="buddy-row">
    {BUDDY_NUDGES.map(message => <button key={message} className="ghost" type="button" disabled={buddies.status !== 'ready'}
      onClick={() => buddies.act({ action: 'nudge', pair_id: pair.id, day: calendar.date, message })}>{message}</button>)}
  </div>;
  return <article className={'buddy-stack buddy-pane' + (asked ? ' buddy-hero' : '')}>
    <div className="buddy-row">
      <Avatar name={pair.name} />
      <h3 className="buddy-grow">{pair.name}{asked && ' asked for a push.'}</h3>
    </div>
    <div>
      <p>{todayLabel(pair)}</p>
      {calendar.planned > 0 && <p className="buddy-note">This week · {calendar.done} of {calendar.planned} planned {calendar.planned === 1 ? 'day' : 'days'} completed</p>}
    </div>
    {last && !(asked && last.kind === 'ask') && <p className="buddy-note">{last.name} {updateText(last)} · {whenText(last.created_at)}</p>}
    {!sent ? buttons : sent < 3 ? <details>
      <summary>{sent} of 3 pushes sent today · Send another</summary>{buttons}
    </details> : <p className="buddy-note">You’ve sent all three pushes for today.</p>}
    <EndPair buddies={buddies} pair={pair} />
  </article>;
}

function BuddyList({ buddies, ask }: { buddies: Buddies; ask: boolean }) {
  const [invite, setInvite] = useState(ask);
  const { pairs, updates } = buddies.data!;
  const mine = pairs.filter(pair => pair.role === 'member');
  const incoming = pairs.filter(pair => pair.role === 'buddy' && pair.status === 'pending');
  const supporting = pairs.filter(pair => pair.role === 'buddy' && pair.status === 'active')
    .sort((a, b) => Number(wantsPush(b)) - Number(wantsPush(a)));
  return <>
    {incoming.length > 0 && <section className="buddy-stack">
      <h2>Requests</h2>
      {incoming.map(pair => <Pending key={pair.id} buddies={buddies} pair={pair} />)}
    </section>}
    {supporting.length > 0 && <section className="buddy-stack">
      <h2>People you support</h2>
      {supporting.map(pair => <Support key={pair.id} buddies={buddies} pair={pair} />)}
    </section>}
    <section className="buddy-stack">
      <div className="buddy-row">
        <h2 className="buddy-grow">Your buddies</h2>
        {mine.length < 3 && <button type="button" className="ghost" aria-expanded={invite}
          onClick={() => setInvite(!invite)}>Ask a buddy</button>}
      </div>
      {invite && mine.length < 3 && <Invite buddies={buddies} close={() => setInvite(false)} />}
      {!mine.length && !invite && <div className="buddy-pane">
        <h3>Want a little encouragement?</h3>
        <p>Ask up to three people from your groups to check in when you miss a planned workout. You can also ask for a push from today’s plan.</p>
      </div>}
      {mine.map(pair => pair.status === 'pending'
        ? <Pending key={pair.id} buddies={buddies} pair={pair} />
        : <MyBuddy key={pair.id} buddies={buddies} pair={pair} />)}
      <p className="buddy-note">Only planned workout status, weekly counts and optional workout names are shared with your buddies.
        {' '}Routes, heart rate, weights and load stay private.</p>
    </section>
    {updates.length > 0 && <section className="buddy-stack">
      <h2>Recent updates</h2>
      <ul className="buddy-pane buddy-updates">
        {updates.map(update => <li key={update.id} className="buddy-row">
          <span className="buddy-grow"><strong>{update.name}</strong> {updateText(update)}</span>
          <span className="buddy-note">{whenText(update.created_at)}</span>
        </li>)}
      </ul>
    </section>}
  </>;
}

export function BuddiesPage({ buddies, ask = false }: { buddies: Buddies; ask?: boolean }) {
  const { status } = buddies;
  return <main className="training-frame buddies-page">
    <div className="buddies-content">
      <div className="buddy-row">
        <h1 className="buddy-grow">Buddies</h1>
        <button type="button" className="buddy-link" disabled={status === 'loading' || status === 'saving' || status === 'unconfirmed'}
          onClick={buddies.refresh}>Refresh buddies</button>
      </div>
      <BuddyStatus buddies={buddies} />
      {buddies.data && <BuddyList key={String(ask)} buddies={buddies} ask={ask} />}
    </div>
  </main>;
}

/** Keep the calendar quiet when nobody is paired or a deployment lacks Buddies. */
export function BuddiesToday({ buddies, today, scheduled }: { buddies: Buddies; today: string; scheduled?: boolean }) {
  const { data, status } = buddies;
  if (scheduled && status === 'ready' && data?.candidates.length && !data.pairs.some(pair => pair.role === 'member')) {
    return <a className="buddy-link" href="#buddies/ask">Ask a buddy <span aria-hidden="true">→</span></a>;
  }
  const mine = data?.pairs.filter(pair => pair.role === 'member' && pair.status === 'active' && pair.calendar?.date === today
    && (pair.calendar.today.status === 'planned' || data.updates.some(update =>
      update.pair_id === pair.id && update.kind === 'nudge' && (update.day === today || canReply(pair, update)))));
  if (!mine?.length && !buddies.notice && status !== 'unconfirmed') return null;
  return <section className="buddies-today buddy-stack" aria-label="Your buddies">
    <BuddyStatus buddies={buddies} />
    {mine?.map(pair => {
      const name = firstName(pair.name);
      return <div className="buddy-stack" key={pair.id}>
        {pair.calendar?.today.status === 'planned' && <>
          {pair.asked_today ? <strong>You asked {name} for a push.</strong>
            : <button type="button" className="ghost" disabled={status !== 'ready'}
              onClick={() => buddies.act({ action: 'ask', pair_id: pair.id, day: today })}>Ask {name} for a push</button>}
          <p className="buddy-note">{pair.settings.missed
            ? name + ' gets an update tomorrow around ' + checkInTime(pair.settings.hour) + ' if you miss today’s workout.'
            : 'Missed workout alerts are off for ' + name + '.'}</p>
        </>}
        <Replies buddies={buddies} pair={pair} />
      </div>;
    })}
    <a className="buddy-link" href="#buddies">Buddies <span aria-hidden="true">→</span></a>
  </section>;
}
