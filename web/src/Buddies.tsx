import { useEffect, useRef, useState } from 'react';
import {
  BUDDY_NUDGES, BUDDY_REPLIES, DEFAULT_BUDDY_SETTINGS, buddyHours, buddyInviteLink,
  type BuddyPair, type BuddyUpdate,
} from '../../src/buddies';
import { formatScheduleTime } from './model';
import { whenText } from './connections';
import { ApiError } from './api';
import { buddyContacts, canReply, hasRoomForBuddy, normalizedBuddyCode, wantsPush, type Buddies } from './useBuddies';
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

function planName(pair: BuddyPair, pairs: BuddyPair[]) {
  const first = (name: string) => name.trim().split(/\s+/)[0]!;
  const short = first(pair.name);
  const ambiguous = pairs.some(other => pair.id !== other.id
    && (!pair.connection_id || pair.connection_id !== other.connection_id)
    && first(other.name).toLowerCase() === short.toLowerCase());
  return ambiguous || pair.name.includes('#') ? pair.name : short;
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
  ['names', 'Include workout names'],
] as const;

/** Each participant reviews their own settings before reciprocal sharing starts. */
function Sharing({ buddies, person, close }: {
  buddies: Buddies; person: BuddyPair | { name: string; code: string }; close: () => void;
}) {
  const edit = 'settings' in person && person.status === 'active';
  const [settings, setSettings] = useState(edit ? person.settings : DEFAULT_BUDDY_SETTINGS);
  const name = person.name;
  const busy = buddies.status !== 'ready';
  async function send() {
    const ok = await buddies.act('code' in person
      ? { action: 'connect', code: person.code, settings }
      : person.status === 'pending' ? { action: 'confirm', pair_id: person.id, settings }
      : { action: 'settings', pair_id: person.id, expected: person.settings, settings });
    if (ok) close();
  }
  return <div className="buddy-stack">
    <h3>{'code' in person ? 'Ask ' + person.name + ' to be your buddy?' : 'What should ' + name + ' hear from you?'}</h3>
    <p className="buddy-note">{!edit && 'Once you both agree, '}{name} can see your planned workout status and weekly count.</p>
    <fieldset disabled={busy} className="buddy-options">
      <legend className="visually-hidden">Updates for {name}</legend>
      {checks.map(([key, label]) => <label key={key}>
        <input type="checkbox" checked={settings[key]} onChange={e => setSettings({ ...settings, [key]: e.target.checked })} />
        {label}
      </label>)}
      {(settings.missed || settings.upcoming) && <label>Alert time
        <select aria-label="Alert time" value={settings.hour} onChange={e => setSettings({ ...settings, hour: Number(e.target.value) })}>
          {buddyHours(settings.hour).map(hour => <option key={hour} value={hour}>{checkInTime(hour)}</option>)}
        </select>
        <span className="buddy-note">Your local time</span>
      </label>}
    </fieldset>
    <p className="buddy-note">When health workout sharing is on in Settings, imports from Apple Health and Health Connect
      count toward completion. Your buddy sees only the completion status from these imports.</p>
    <p className="buddy-note">{name} also gets an update if you finish after a push that day.</p>
    <div className="buddy-row">
      <button type="button" className="primary" disabled={busy} onClick={send}>
        {edit ? 'Save sharing' : 'code' in person ? 'Send request' : 'Accept request'}
      </button>
      <button type="button" className="buddy-link" onClick={close}>Cancel</button>
    </div>
  </div>;
}

function MyCode({ buddies, room }: { buddies: Buddies; room: boolean }) {
  const invite = buddies.data!.invite;
  const [copy, setCopy] = useState<'copied' | 'failed'>();
  const [expired, setExpired] = useState(() => !!invite && invite.expires_at <= Date.now());
  useEffect(() => {
    if (!invite) return;
    const timeout = window.setTimeout(() => setExpired(true), Math.max(0, invite.expires_at - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [invite]);
  const busy = buddies.status !== 'ready';
  const disclosure = <p className="buddy-note">Anyone with the link can see your name and send a request.
    {' '}Workout updates start when you both agree.</p>;
  if (!invite || expired) return room ? <div className="buddy-stack">
    <h3>Invite a friend</h3>
    <p className="buddy-note">{expired && 'Your link expired. '}Send one friend a private link. It works once and lasts 24 hours. They don’t need Très Fort yet.</p>
    {disclosure}
    <button className="ghost" type="button" disabled={busy} onClick={() => buddies.act({ action: 'invite' })}>Create invite link</button>
  </div> : null;
  const link = buddyInviteLink(invite.code);
  async function copyLink() {
    try { await navigator.clipboard.writeText(link); setCopy('copied'); }
    catch { setCopy('failed'); }
  }
  return <div className="buddy-stack">
    <h3>Your invite link</h3>
    {disclosure}
    {room && <>
      <code className="buddy-code">{link}</code>
      <p className="buddy-note">Send it to one person. If the link won’t open, they can enter the code after the # in Buddies. Expires {new Date(invite.expires_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.</p>
    </>}
    <div className="buddy-row">
      {room && <button type="button" className="ghost" disabled={busy} onClick={copyLink}>Copy invite link</button>}
      <button type="button" className="buddy-link" disabled={busy}
        onClick={() => buddies.act({ action: 'revoke_invite', invite_id: invite.id })}>Turn off link</button>
    </div>
    {copy && <p role="status" className="buddy-note">{copy === 'copied' ? 'Copied.' : 'Select the link above to copy it.'}</p>}
  </div>;
}

/** `linked` came from a friend's link, so it's looked up without typing.
 * Nothing is sent until the member sees who it's from and sends a request. */
function Invite({ buddies, close, room, linked }: {
  buddies: Buddies; close: () => void; room: boolean; linked: string | null;
}) {
  const own = linked !== null && buddies.data!.invite?.code === linked;
  const opening = useRef(linked !== null && !own && room);
  const [input, setInput] = useState(opening.current ? linked! : '');
  const [review, setReview] = useState<{ name: string; code: string }>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const preview = useRef<AbortController | null>(null);
  const picker = useRef<HTMLElement>(null);
  useEffect(() => () => preview.current?.abort(), []);
  useEffect(() => {
    const heading = picker.current?.querySelector('h3');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'nearest' });
  }, [review]);
  useEffect(() => {
    // An aborted lookup (React replays effects in development) starts again.
    const busy = preview.current && !preview.current.signal.aborted;
    if (opening.current && !busy && buddies.status === 'ready') void check();
  });
  async function check() {
    const code = normalizedBuddyCode(input);
    if (!code) { setError('Enter all 16 characters of the code, or paste the whole link.'); return; }
    preview.current?.abort();
    const request = new AbortController();
    preview.current = request;
    setChecking(true);
    setError(undefined);
    try {
      const name = await buddies.preview(code, request.signal);
      if (!request.signal.aborted) setReview({ code, name });
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof ApiError && [400, 404].includes(failure.status)
        ? 'This invite has expired or was already used. Ask your friend for a new one.' : 'Couldn’t check the invite. Try again.');
    } finally {
      if (!request.signal.aborted) {
        opening.current = false;
        setChecking(false);
      }
    }
  }
  return <section ref={picker} className="buddy-pane buddy-stack">
    {review && room ? <Sharing buddies={buddies} person={review} close={close} /> : <>
      {own && <p role="status">This is your own invite. Send the link to a friend.</p>}
      <div className="buddy-invite">
        <MyCode buddies={buddies} room={room} key={buddies.data!.invite?.id ?? 'none'} />
        {room && <form className="buddy-stack" onSubmit={event => { event.preventDefault(); void check(); }}>
          <h3><label htmlFor="buddy-code">Got an invite?</label></h3>
          <input id="buddy-code" autoComplete="off" autoCapitalize="characters" spellCheck={false}
            placeholder="Paste a link or code" value={input} onChange={event => {
              preview.current?.abort();
              opening.current = false;
              setChecking(false);
              setError(undefined);
              setInput(event.target.value);
            }} />
          <button type="submit" disabled={buddies.status !== 'ready' || checking || !input.trim()}>
            {checking ? 'Checking…' : 'Review invite'}
          </button>
          {error && <p role="alert" className="buddy-note">{error}</p>}
        </form>}
      </div>
      <button type="button" className="buddy-link" onClick={close}>Close</button>
    </>}
  </section>;
}

type PairProps = { buddies: Buddies; pair: BuddyPair };

function Pending({ buddies, pair }: PairProps) {
  const [review, setReview] = useState(false);
  const incoming = pair.role === 'buddy';
  const disabled = buddies.status !== 'ready';
  return <article className="buddy-pane buddy-stack">
    <div className="buddy-row">
      <Avatar name={pair.name} />
      <div className="buddy-grow">
        <h3>{pair.name}{incoming && (pair.connection_id ? ' wants to be buddies' : ' asked for your support')}</h3>
        {pair.connection_id && <p className="buddy-note">Request #{pair.connection_id.slice(0, 6).toUpperCase()}</p>}
        <p className="buddy-note">{!incoming ? 'Waiting for a response. Your workout updates stay private until they accept.'
          : pair.connection_id ? 'Review what you’ll share before you accept.'
          : 'You’ll see their workout updates. Your own workouts stay private.'}</p>
      </div>
      {incoming ? <>
        {pair.connection_id
          ? <button type="button" className="ghost" disabled={disabled} aria-expanded={review}
            onClick={() => setReview(!review)}>Review</button>
          : <button type="button" className="primary" disabled={disabled}
            onClick={() => buddies.act({ action: 'accept', pair_id: pair.id })}>Accept</button>}
        <button type="button" className="ghost" disabled={disabled} onClick={() => buddies.act({ action: 'decline', pair_id: pair.id })}>Decline</button>
      </> : <button type="button" className="buddy-link" disabled={disabled} onClick={() => buddies.act({ action: 'cancel', pair_id: pair.id })}>Cancel request</button>}
    </div>
    {review && incoming && pair.connection_id && <div className="buddy-lined">
      <Sharing buddies={buddies} person={pair} close={() => setReview(false)} />
    </div>}
  </article>;
}

function EndPair({ buddies, pair }: PairProps) {
  const [confirm, setConfirm] = useState(false);
  return confirm ? <div className="buddy-row">
    <span className="buddy-grow">{pair.connection_id ? 'Stop sharing workout updates in both directions with ' : pair.role === 'member' ? 'Stop sharing your workout updates with ' : 'Stop supporting '}{pair.name}?</span>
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

function BuddyCard({ buddies, sharing, supporting }: { buddies: Buddies; sharing?: BuddyPair; supporting?: BuddyPair }) {
  const [editing, setEditing] = useState(false);
  const pair = sharing ?? supporting!;
  const asked = supporting && wantsPush(supporting);
  return <article className={'buddy-stack buddy-pane' + (asked && !editing ? ' buddy-hero' : '')}>
    <div className="buddy-row">
      <Avatar name={pair.name} />
      <div className="buddy-grow">
        <h3>{pair.name}{asked && ' asked for a push.'}</h3>
        <p className="buddy-note">{sharing && supporting ? 'You support each other'
          : sharing ? 'Supports you' : 'You support ' + pair.name}</p>
      </div>
      {sharing && <button type="button" className="buddy-link" aria-expanded={editing} onClick={() => setEditing(!editing)}>Sharing</button>}
    </div>
    {editing && sharing && <div className="buddy-lined">
      <Sharing key={JSON.stringify(sharing.settings)} person={sharing} buddies={buddies} close={() => setEditing(false)} />
    </div>}
    {sharing && <Replies buddies={buddies} pair={sharing} />}
    {supporting && <Support buddies={buddies} pair={supporting} />}
    <div className="buddy-row buddy-lined">
      {sharing && <a href="#plan" className="buddy-link">Today’s workout <span aria-hidden="true">→</span></a>}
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
  return <>
    <div>
      <p>{todayLabel(pair)}</p>
      {calendar.planned > 0 && <p className="buddy-note">This week · {calendar.done} of {calendar.planned} planned {calendar.planned === 1 ? 'day' : 'days'} completed</p>}
    </div>
    {last && !(asked && last.kind === 'ask') && <p className="buddy-note">{last.name} {updateText(last)} · {whenText(last.created_at)}</p>}
    {!sent || asked ? buttons : sent < 3 ? <details>
      <summary>{sent} of 3 pushes sent today · Send another</summary>{buttons}
    </details> : <p className="buddy-note">You’ve sent all three pushes for today.</p>}
  </>;
}

function BuddyList({ buddies, ask, invite, onInviteDone }: Required<PageProps>) {
  const [adding, setAdding] = useState(ask);
  const data = buddies.data!;
  const { pairs, updates } = data;
  const before = useRef(pairs.length);
  // Sending the request spends the invite, even when only a retry confirmed it.
  const linked = pairs.length === before.current ? invite : null;
  useEffect(() => { if (invite && !linked) onInviteDone(); });
  const room = hasRoomForBuddy(data);
  const canInvite = data.invite !== undefined && (room || !!data.invite);
  const requests = pairs.filter(pair => pair.status === 'pending');
  const contacts = buddyContacts(data);
  return <>
    {requests.length > 0 && <section className="buddy-stack">
      <h2>Requests</h2>
      {requests.map(pair => <Pending key={pair.id} buddies={buddies} pair={pair} />)}
    </section>}
    <section className="buddy-stack">
      <div className="buddy-row">
        <h2 className="buddy-grow">{pairs.length ? 'Your buddies' : 'Keep each other going'}</h2>
        {canInvite && <button type="button" className="ghost" aria-expanded={adding}
          onClick={() => setAdding(!adding)}>{data.invite ? 'View invite link' : 'Add a buddy'}</button>}
      </div>
      {!pairs.length && <p>Pair up privately with a friend. Check in after a missed workout or ask for encouragement from Plan.</p>}
      {!room && <p className="buddy-note">You can have up to three buddies, including pending requests.</p>}
      {adding && canInvite && <Invite key={pairs.length} buddies={buddies} room={room} linked={linked}
        close={() => { if (invite) onInviteDone(); else setAdding(false); }} />}
      {contacts.map(contact => <BuddyCard {...contact} key={contact.id} buddies={buddies} />)}
      <p className="buddy-note">You each choose what to share.{!adding && ' Workout updates begin when you both agree.'}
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

type PageProps = { buddies: Buddies; ask?: boolean; invite?: string | null; onInviteDone?: () => void };

export function BuddiesPage({ buddies, ask = false, invite = null, onInviteDone = () => {} }: PageProps) {
  const { status } = buddies;
  return <main className="training-frame buddies-page">
    <div className="buddies-content">
      <div className="buddy-row">
        <h1 className="buddy-grow">Buddies</h1>
        <button type="button" className="buddy-link" disabled={status === 'loading' || status === 'saving' || status === 'unconfirmed'}
          onClick={buddies.refresh}>Refresh buddies</button>
      </div>
      <BuddyStatus buddies={buddies} />
      {buddies.data && <BuddyList key={String(ask) + (invite ?? '')} buddies={buddies} ask={ask}
        invite={invite} onInviteDone={onInviteDone} />}
    </div>
  </main>;
}

/** Keep the calendar quiet when nobody is paired or a deployment lacks Buddies. */
export function BuddiesToday({ buddies, today, scheduled }: { buddies: Buddies; today: string; scheduled?: boolean }) {
  const { data, status } = buddies;
  if (scheduled && status === 'ready' && data?.invite !== undefined && hasRoomForBuddy(data)
      && !data.pairs.some(pair => pair.role === 'member' || pair.status === 'pending')) {
    return <a className="buddy-link" href="#buddies/ask">Ask a buddy <span aria-hidden="true">→</span></a>;
  }
  const mine = data?.pairs.filter(pair => pair.role === 'member' && pair.status === 'active' && pair.calendar?.date === today
    && (pair.calendar.today.status === 'planned' || data.updates.some(update =>
      update.pair_id === pair.id && update.kind === 'nudge' && (update.day === today || canReply(pair, update)))));
  if (!mine?.length && !buddies.notice && status !== 'unconfirmed') return null;
  return <section className="buddies-today buddy-stack" aria-label="Your buddies">
    <BuddyStatus buddies={buddies} />
    {mine?.map(pair => {
      const name = planName(pair, data!.pairs);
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
