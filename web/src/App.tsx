import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchExercises,
  fetchMe,
  fetchState,
  connectionWrites,
  isVersionConflict,
  ApiError,
  AccountChangedError,
  planWrites,
  signOut,
  SignedOutError,
  type Me,
  type Reviewed,
  type StateResponse,
} from './api';
import { describeWriteError } from './editing';
import { WorkoutsPage, type Catalog, type Write } from './WorkoutEditor';
import { ActivityPage } from './ActivityPage';
import { RouteRecordsPage } from './RouteRecordsPage';
import { BlockPage } from './BlockPage';
import { PlanPage } from './PlanPage';
import { BuddiesLink, BuddiesPage, BuddiesToday, useBuddies } from './Buddies';
import { forgetBuddyInvite, takeBuddyInvite } from './buddyInviteLink';
import { PlanTabs } from './PlanTabs';
import { DiagnosticsPage } from './DiagnosticsPage';
import { MembersPage } from './MembersPage';
import { AnalysisPage, type AnalysisPageKey } from './AnalysisPage';
import { isMethodSection, type MethodSection } from './MethodologyPage';
import { prefersMiles } from './model';
import type { SessionRow } from '../../src/types';
import { editorDraftStore } from './editorDrafts';
import { applyFeedbackReceipt } from './workoutFeedback';
import { StateReadOrder } from './stateReadOrder';
import { SettingsPage, type SettingsSection } from './SettingsPage';
import { SetupFlow, type SetupExit } from './SetupFlow';
import { createWithGoogleHref } from './signInMethods';
import {
  APP_STORE_URL,
  connectErrorText,
  connectReturnFrom,
  opensSetup,
  PROVIDER_NAMES,
  safeStore,
  setupInProgress,
  type ConnectReturn,
} from './connections';

type Load =
  | { kind: 'loading' }
  | { kind: 'signed_out' }
  | { kind: 'account_changed' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; me: Me; state: StateResponse };

const SIGNIN_PROBLEMS: Record<string, string> = {
  cancelled: 'Sign in was cancelled.',
  failed: 'Sign in didn’t work. Please try again.',
  unavailable: 'This account can’t be used right now.',
  no_account: 'No Très Fort account uses that Google account yet.',
};

export function App() {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [loadAttempt, setLoadAttempt] = useState(0);
  const readOrder = useRef(new StateReadOrder());
  const [buddyInvite, setBuddyInvite] = useState(takeBuddyInvite);
  useEffect(() => {
    const onHash = () => setBuddyInvite(takeBuddyInvite());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const onBuddyInviteDone = useCallback(() => { forgetBuddyInvite(); setBuddyInvite(null); }, []);

  useEffect(() => {
    let live = true;
    let ticket = readOrder.current.startAccountLoad();
    fetchMe().then(async me => {
      if (!live) return;
      const scoped = readOrder.current.bindAccount(ticket, me.id);
      if (!scoped) return;
      ticket = scoped;
      const state = await fetchState(me.id);
      if (live) setLoad(current => readOrder.current.isCurrent(ticket) ? { kind: 'ready', me, state } : current);
    })
      .catch((error: unknown) => {
        if (!live || !readOrder.current.isCurrent(ticket)) return;
        readOrder.current.startAccountLoad();
        if (error instanceof AccountChangedError) setLoad({ kind: 'account_changed' });
        else if (error instanceof SignedOutError) setLoad({ kind: 'signed_out' });
        else setLoad({ kind: 'error', message: 'Your plan couldn’t be loaded. Refresh to try again.' });
      });
    return () => { live = false; readOrder.current.startAccountLoad(); };
  }, [loadAttempt]);

  // After a write, the page shows the plan as the API now has it.
  const accountId = load.kind === 'ready' ? load.me.id : null;
  const reload = useCallback(async () => {
    if (!accountId) throw new SignedOutError();
    const ticket = readOrder.current.startRead(accountId);
    if (!ticket) return;
    try {
      const state = await fetchState(accountId);
      setLoad((current) => readOrder.current.isCurrent(ticket) && current.kind === 'ready' && current.me.id === accountId
        ? { ...current, state } : current);
    } catch (error) {
      if (!readOrder.current.isCurrent(ticket)) return;
      if (error instanceof AccountChangedError) {
        readOrder.current.clearAccount(accountId);
        setLoad({ kind: 'account_changed' });
      }
      throw error;
    }
  }, [accountId]);

  const onFeedbackSaved = useCallback((session: SessionRow, reviewed: SessionRow) => {
    if (!accountId || session.user_id !== accountId || !readOrder.current.acknowledge(accountId)) return;
    setLoad(current => current.kind === 'ready' && current.me.id === accountId
      ? { ...current, state: applyFeedbackReceipt(current.state, session, accountId, reviewed) } : current);
  }, [accountId]);

  const onSignedOut = useCallback((error?: unknown) => {
    if (!accountId || !readOrder.current.clearAccount(accountId)) return;
    setLoad(current => error instanceof AccountChangedError || current.kind === 'account_changed'
      ? { kind: 'account_changed' } : { kind: 'signed_out' });
  }, [accountId]);

  if (load.kind === 'loading') return <main className="centered" aria-busy="true"><p className="muted">Loading your plan…</p></main>;
  if (load.kind === 'signed_out') return <SignIn buddyInvite={buddyInvite !== null} />;
  if (load.kind === 'account_changed') return <main className="centered">
    <h1>Your account changed in another tab</h1>
    <p>Load the current account to continue. Any retained drafts stay with their original account.</p>
    <button type="button" onClick={() => {
      readOrder.current.startAccountLoad(); setLoad({ kind: 'loading' }); setLoadAttempt(value => value + 1);
    }}>Load current account</button>
  </main>;
  if (load.kind === 'error') return <main className="centered"><p role="alert">{load.message}</p></main>;
  return <Planner key={load.me.id} me={load.me} state={load.state} reload={reload} onFeedbackSaved={onFeedbackSaved} onSignedOut={onSignedOut}
    buddyInvite={buddyInvite} onBuddyInviteDone={onBuddyInviteDone} />;
}

type View =
  | { kind: 'plan'; scheduleWorkoutId?: string | null }
  | { kind: 'block'; start?: boolean }
  | { kind: 'activity'; entryKey: string | null }
  | { kind: 'routes'; courseId: string | null; activityId: string | null }
  | { kind: 'analysis'; page: AnalysisPageKey; section: MethodSection | null }
  | { kind: 'workouts'; workoutId: string | null }
  | { kind: 'diagnostics' }
  | { kind: 'members' }
  | { kind: 'buddies'; ask?: boolean }
  | { kind: 'setup' }
  | { kind: 'settings'; section: SettingsSection };

/** `#plan` (and the older `#calendar`) opens the Plan page,
 * `#plan/schedule/<id>` with a workout to add to the usual week, `#block`
 * the training program (a tab of Plan), `#workouts` and `#workouts/<id>` the
 * workout editor (a tab of Plan), `#activity` and
 * `#activity/<entry key>` the Activity page, `#analysis` the Progress
 * overview, `#analysis/load` training load, `#analysis/event` its Event page and
 * `#analysis/methodology[/<section>]` its Methodology page, `#diagnostics`
 * the owner's Diagnostics page, `#members` the owner's Members page,
 * `#buddies` accountability buddies, `#buddies/ask` inviting a buddy, `#buddies/invite/<code>` a friend's invite, `#setup` the first-run setup, `#settings[/connections|/coach|/sign-in]` Settings
 * (a provider's return query after it is ignored), `#block/start` program
 * setup; anything else the Plan page. */
export function viewFromHash(hash: string): View {
  const schedule = /^#(?:plan|calendar)\/schedule\/([^/]+)$/.exec(hash);
  if (schedule) return { kind: 'plan', scheduleWorkoutId: safeDecode(schedule[1]!) };
  if (hash === '#diagnostics') return { kind: 'diagnostics' };
  if (hash === '#buddies/ask' || hash.startsWith('#buddies/invite/')) return { kind: 'buddies', ask: true };
  if (hash === '#buddies') return { kind: 'buddies' };
  if (hash === '#members') return { kind: 'members' };
  if (hash === '#block') return { kind: 'block' };
  if (hash === '#block/start') return { kind: 'block', start: true };
  if (hash === '#setup') return { kind: 'setup' };
  const newRoute = /^#routes\/new\/([^/]+)$/.exec(hash);
  if (newRoute) return { kind: 'routes', courseId: null, activityId: safeDecode(newRoute[1]!) };
  const route = /^#routes(?:\/([^/]+))?$/.exec(hash);
  if (route) return { kind: 'routes', courseId: route[1] ? safeDecode(route[1]) : null, activityId: null };
  const settings = /^#settings(?:\/(connections|coach|sign-in))?(?:\?.*)?$/.exec(hash);
  if (settings) return { kind: 'settings', section: settings[1] === 'coach' || settings[1] === 'sign-in' ? settings[1] : 'connections' };
  if (hash === '#analysis') return { kind: 'analysis', page: 'overview', section: null };
  if (hash === '#analysis/load') return { kind: 'analysis', page: 'load', section: null };
  if (hash === '#analysis/strength') return { kind: 'analysis', page: 'strength', section: null };
  for (const page of ['running', 'rides', 'records', 'recovery'] as const) {
    if (hash === `#analysis/${page}`) return { kind: 'analysis', page, section: null };
  }
  if (hash === '#analysis/event') return { kind: 'analysis', page: 'event', section: null };
  const method = /^#analysis\/methodology(?:\/([^/]+))?$/.exec(hash);
  if (method) return { kind: 'analysis', page: 'methodology', section: isMethodSection(method[1] ?? null) ? method[1] as MethodSection : null };
  const activity = /^#activity(?:\/(.+))?$/.exec(hash);
  if (activity) return { kind: 'activity', entryKey: activity[1] ? safeDecode(activity[1]) ?? activity[1] : null };
  const match = /^#workouts(?:\/(.+))?$/.exec(hash);
  if (!match) return { kind: 'plan' };
  return { kind: 'workouts', workoutId: match[1] ? safeDecode(match[1]) : null };
}

export function hashFor(view: View): string {
  if (view.kind === 'plan') {
    return view.scheduleWorkoutId ? `#plan/schedule/${encodeURIComponent(view.scheduleWorkoutId)}` : '#plan';
  }
  if (view.kind === 'block') return view.start ? '#block/start' : '#block';
  if (view.kind === 'setup') return '#setup';
  if (view.kind === 'settings') return `#settings/${view.section}`;
  if (view.kind === 'diagnostics') return '#diagnostics';
  if (view.kind === 'buddies') return view.ask ? '#buddies/ask' : '#buddies';
  if (view.kind === 'members') return '#members';
  if (view.kind === 'routes') return view.activityId ? `#routes/new/${encodeURIComponent(view.activityId)}` : view.courseId ? `#routes/${encodeURIComponent(view.courseId)}` : '#routes';
  if (view.kind === 'analysis') {
    if (view.page === 'overview') return '#analysis';
    if (view.page !== 'methodology') return `#analysis/${view.page}`;
    return view.section ? `#analysis/methodology/${view.section}` : '#analysis/methodology';
  }
  if (view.kind === 'activity') return view.entryKey ? `#activity/${encodeURIComponent(view.entryKey)}` : '#activity';
  return view.workoutId ? `#workouts/${encodeURIComponent(view.workoutId)}` : '#workouts';
}

function safeDecode(text: string): string | null {
  try { return decodeURIComponent(text); } catch { return null; }
}

type Notice = { kind: 'conflict' | 'error' | 'done'; text: string; refresh?: boolean; link?: { href: string; label: string } };

/** Connections finished in this page load, so a re-render never finishes one twice. */
const finishing = new Set<string>();

/**
 * A provider's sign-in comes back to `#settings/connections?…`. The page
 * takes the completion out of the address at once, and goes back to the
 * setup step or to Settings.
 */
function takeConnectReturn(accountId: string): ConnectReturn | null {
  const arrival = connectReturnFrom(window.location.hash);
  if (!arrival) return null;
  const back = setupInProgress(safeStore('session'), accountId) ? '#setup' : '#settings/connections';
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${back}`);
  return arrival;
}

const CONFLICT_TEXT = 'Your plan changed in the app or with your coach. Your target drafts, edits to existing groups, and program drafts are kept. Review the latest saved values before saving again.';

/** Whether the site offers Sign in with Google (the gateway knows its client ID). */
export function useGoogleSignIn(): boolean {
  const [google, setGoogle] = useState(false);
  useEffect(() => {
    let live = true;
    fetch('/auth/providers', { headers: { accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { google?: unknown } | null) => { if (live) setGoogle(body?.google === true); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return google;
}

function SignIn({ buddyInvite }: { buddyInvite: boolean }) {
  const problem = new URLSearchParams(window.location.search).get('signin');
  const opensBlock = window.location.hash === '#block';
  const returnQuery = opensBlock ? `?return=${encodeURIComponent('/#block')}` : '';
  const signInHref = `/auth/apple/start${returnQuery}`;
  const google = useGoogleSignIn();
  return (
    <main className="signin">
      <div className="signin-card">
        <img src="/assets/app-icon.png" alt="" width={72} height={72} />
        <h1 className="wordmark">Très Fort</h1>
        <p className="lede">Everything you train. One plan.</p>
        <p className="muted">Plan your week here. Follow workouts and record runs in the iPhone app.</p>
        {buddyInvite && <p><strong>You have a buddy invite.</strong> Sign in or create an account to see who it’s from.</p>}
        {opensBlock && <p className="muted">Continue to open or create a training program.</p>}
        {problem && SIGNIN_PROBLEMS[problem] && <p role="alert" className="problem">{SIGNIN_PROBLEMS[problem]}</p>}
        {problem === 'no_account' && google && (
          <div className="no-account">
            <p className="muted">Already use Très Fort? Continue with Apple, then add Google in Settings → Sign-in methods.</p>
            <a className="google-button" href={createWithGoogleHref(opensBlock ? '/#block' : null)}>
              <GoogleLogo /> Create account with Google
            </a>
          </div>
        )}
        <a className="apple-button" href={signInHref}>
          <AppleLogo /> Continue with Apple
        </a>
        {google && (
          <a className="google-button" href={`/auth/google/start${returnQuery}`}>
            <GoogleLogo /> Continue with Google
          </a>
        )}
        <p className="fine">
          {google
            ? 'Create an account or sign in. Already use Très Fort? Sign in the same way you did before.'
            : 'Create an account or sign in. Already use Très Fort? Use the same Apple account.'}
        </p>
      </div>
    </main>
  );
}

export function AppleLogo() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" focusable="false">
      <path fill="currentColor" d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
    </svg>
  );
}

/** Google's "G", as its sign-in branding guidelines ask for on this button. */
export function GoogleLogo() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" width="18" height="18" focusable="false">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

function TrainingHeader({ me, current, attention, onSignOut }: {
  attention: number;
  me: Me; current: View['kind']; onSignOut: () => void;
}) {
  const account = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const name = me.display_name?.trim() || me.email || 'Signed in';
  const parts = name.split(/\s+/);
  const initials = [parts[0], ...(parts.length > 1 ? [parts.at(-1)] : [])]
    .map(word => Array.from(word ?? '')[0]).join('').toLocaleUpperCase();
  const inAccount = current === 'settings' || current === 'members' || current === 'diagnostics';
  const inPlan = current === 'plan' || current === 'block' || current === 'workouts';

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!account.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    const close = () => setOpen(false);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    window.addEventListener('hashchange', close);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('hashchange', close);
    };
  }, [open]);

  return (
    <header className="topbar">
      <div className="training-frame topbar-inner">
        <div className="brand"><img src="/assets/app-icon.png" alt="" width={32} height={32} /><span className="wordmark">Très Fort</span></div>
        <nav className="views" aria-label="Training">
          <a href="#plan" aria-current={inPlan ? 'page' : undefined}>Plan</a>
          <a href="#activity" aria-current={current === 'activity' || current === 'routes' ? 'page' : undefined}>Activity</a>
          <a href="#analysis" aria-current={current === 'analysis' ? 'page' : undefined}>Progress</a>
        </nav>
        <div className="training-tools">
          <BuddiesLink current={current === 'buddies'} attention={attention} />
          <div className="account" ref={account}>
            <button type="button" ref={toggle} className="account-toggle" aria-label="Account menu"
              aria-expanded={open} aria-controls="account-links" aria-current={inAccount ? 'true' : undefined}
              onClick={() => setOpen(value => !value)}>
              <span aria-hidden="true">{initials}</span>
            </button>
            <nav id="account-links" className="account-links" aria-label="Account" hidden={!open} onClick={() => setOpen(false)}>
              <strong>{name}</strong>
              <a href="#settings/connections" aria-current={current === 'settings' ? 'page' : undefined}>Settings</a>
              {me.coach?.is_owner === true && <>
                <span className="account-group">Owner tools</span>
                <a href="#members" aria-current={current === 'members' ? 'page' : undefined}>Members</a>
                <a href="#diagnostics" aria-current={current === 'diagnostics' ? 'page' : undefined}>Diagnostics</a>
              </>}
              <button type="button" onClick={onSignOut}>Sign out</button>
            </nav>
          </div>
        </div>
      </div>
    </header>
  );
}

function Planner({ me, state, reload, onSignedOut, onFeedbackSaved, buddyInvite, onBuddyInviteDone }: {
  buddyInvite: string | null;
  onBuddyInviteDone: () => void;
  me: Me;
  state: StateResponse;
  reload: () => Promise<void>;
  onSignedOut: (error?: unknown) => void;
  onFeedbackSaved: (session: SessionRow, reviewed: SessionRow) => void;
}) {
  const [arrival] = useState(() => takeConnectReturn(me.id));
  const [requestedView, setView] = useState<View>(() => {
    // Signing in returns to the bare address, where a new account would start
    // setup. An invite that led here comes first.
    if (buddyInvite && ['', '#', '#buddies/ask'].includes(window.location.hash)) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#buddies/ask`);
      return { kind: 'buddies', ask: true };
    }
    const opening = opensSetup({ hash: window.location.hash, hasPlan: !!state.plan, local: safeStore('local'), session: safeStore('session'), accountId: me.id });
    if (opening && window.location.hash !== '#setup') {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#setup`);
    }
    return opening ? { kind: 'setup' } : viewFromHash(window.location.hash);
  });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(() => arrival && 'error' in arrival
    ? { kind: 'error', text: connectErrorText(arrival.provider, arrival.error) } : null);
  // Bumped when a connection finishes, so connection statuses are read again.
  const [connections, setConnections] = useState(0);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  // An owner bookmark opened by another member should load the ordinary Plan,
  // including its exercise catalog and active tab.
  const view: View = (requestedView.kind === 'members' || requestedView.kind === 'diagnostics') && me.coach?.is_owner !== true
    ? { kind: 'plan' } : requestedView;
  const buddies = useBuddies(me.id, onSignedOut, state, view.kind);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (editorDraftStore.hasDrafts(me.id)) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [me.id]);

  useEffect(() => {
    const onHash = () => {
      const next = viewFromHash(window.location.hash);
      // Starting a new page from a link at the bottom of a long history
      // should reveal its heading. Record and methodology links manage focus.
      if ((next.kind === 'analysis' && next.page !== 'methodology') || next.kind === 'buddies' || next.kind === 'plan') window.scrollTo(0, 0);
      setView(next);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (!arrival || !('completion' in arrival) || finishing.has(arrival.completion)) return;
    finishing.add(arrival.completion);
    const name = PROVIDER_NAMES[arrival.provider];
    connectionWrites.finish(arrival.provider, arrival.completion, me.id)
      .then(() => setNotice({ kind: 'done', text: `${name} is connected. Your workouts from it will show up shortly.` }))
      .catch((error: unknown) => {
        if (error instanceof SignedOutError) { onSignedOut(error); return; }
        const code = error instanceof ApiError ? (error.body as { error?: unknown } | null)?.error : null;
        setNotice({ kind: 'error', text: connectErrorText(arrival.provider, typeof code === 'string' ? code : 'failed') });
      })
      .finally(() => setConnections((value) => value + 1));
  }, [arrival, me.id, onSignedOut]);

  // The exercise list names exercises for editing, for adding a lift to a
  // day, in Activity records and in Progress highlights.
  useEffect(() => {
    if ((view.kind === 'analysis' && view.page !== 'strength' && view.page !== 'overview' && view.page !== 'records') || view.kind === 'buddies' || view.kind === 'diagnostics' || view.kind === 'members' || view.kind === 'settings' || catalog) return;
    setCatalog({ kind: 'loading' });
    fetchExercises()
      .then((exercises) => setCatalog({ kind: 'ready', exercises }))
      .catch((error: unknown) => {
        if (error instanceof SignedOutError) onSignedOut(error);
        else setCatalog({ kind: 'error' });
      });
  }, [view, catalog, onSignedOut]);

  function go(next: View) {
    window.location.hash = hashFor(next);
    setView(next);
  }

  const leaveSetup = ({ hash, finished }: SetupExit) => {
    window.location.hash = hash;
    setView(viewFromHash(hash));
    if (finished) {
      setNotice({ kind: 'done', text: 'You’re set up. Follow your workouts, use timers and record runs in the iPhone app.',
        link: { href: APP_STORE_URL, label: 'Get the iPhone app' } });
    }
  };

  const write: Write = async (action) => {
    const plan = state.plan;
    setBusy(true);
    setNotice(null);
    try {
      let at: Reviewed;
      if (plan) {
        at = { planId: plan.id, version: plan.version, accountId: me.id };
      } else {
        // A new account has no plan yet; its first workout starts one.
        const started = await planWrites.startPlan();
        at = { planId: started.plan.id, version: started.plan.version, accountId: me.id };
      }
      await action(at);
    } catch (error) {
      if (error instanceof SignedOutError) {
        onSignedOut(error);
      } else if (isVersionConflict(error)) {
        setNotice({ kind: 'conflict', text: CONFLICT_TEXT });
        await reload().catch(() => undefined);
      } else if (error instanceof ApiError && error.status === 409) {
        // A date or workout changed elsewhere (a session started, another
        // device chose a different workout): show the latest before retrying.
        setNotice({ kind: 'conflict', text: describeWriteError(error.body) });
        await reload().catch(() => undefined);
      } else {
        setNotice({ kind: 'error', text: error instanceof ApiError ? describeWriteError(error.body) : 'That change didn’t save. Check your connection and try again.' });
      }
      setBusy(false);
      return false;
    }
    try {
      await reload();
    } catch {
      setNotice({ kind: 'error', text: 'Saved. Refresh your plan to see the change.', refresh: true });
    }
    setBusy(false);
    return true;
  };

  return (
    <div className="shell">
      <TrainingHeader me={me} current={view.kind} attention={buddies.attention} onSignOut={async () => {
        try { await signOut(); onSignedOut(); }
        catch { setNotice({ kind: 'error', text: 'Couldn’t sign out. Please try again.' }); }
      }} />
      {notice && (
        <div className={`notice ${notice.kind}`} role={notice.kind === 'done' ? 'status' : 'alert'}>
          <p>{notice.text}{notice.link && <> <a href={notice.link.href} target="_blank" rel="noopener noreferrer">{notice.link.label}</a></>}</p>
          {notice.refresh && <button type="button" className="ghost small" disabled={busy} onClick={async () => {
            setBusy(true);
            try { await reload(); setNotice(null); }
            catch (error) {
              if (error instanceof SignedOutError) onSignedOut(error);
              else setNotice({ kind: 'error', text: 'Your saved change is safe, but the plan still couldn’t be refreshed. Try again when you’re connected.', refresh: true });
            }
            finally { setBusy(false); }
          }}>Refresh plan</button>}
          <button type="button" className="ghost small" onClick={() => setNotice(null)}>Dismiss</button>
        </div>
      )}
      {view.kind === 'setup' ? (
        <SetupFlow accountId={me.id} state={state} write={write} busy={busy} catalog={catalog ?? { kind: 'loading' }}
          miles={prefersMiles()} refresh={connections} onSignedOut={onSignedOut} onExit={leaveSetup} />
      ) : view.kind === 'buddies' ? (
        <BuddiesPage buddies={buddies} ask={view.ask} invite={view.ask ? buddyInvite : null}
          onInviteDone={() => { onBuddyInviteDone(); go({ kind: 'buddies' }); }} />
      ) : view.kind === 'settings' ? (
        <SettingsPage accountId={me.id} section={view.section} refresh={connections} onSignedOut={onSignedOut} />
      ) : view.kind === 'diagnostics' ? (
        <DiagnosticsPage onSignedOut={onSignedOut} />
      ) : view.kind === 'members' ? (
        <MembersPage onSignedOut={onSignedOut} />
      ) : view.kind === 'workouts' ? (
        <><PlanTabs current="workouts" /><WorkoutsPage
          workouts={state.plan?.workouts ?? []}
          version={state.plan?.version ?? 0}
          selectedId={view.workoutId}
          onSelect={(workoutId) => go({ kind: 'workouts', workoutId })}
          onSchedule={(scheduleWorkoutId) => go({ kind: 'plan', scheduleWorkoutId })}
          schedule={state.plan?.schedule}
          accountId={me.id}
          planId={state.plan?.id ?? null}
          reload={reload}
          onSignedOut={onSignedOut}
          write={write}
          busy={busy}
          catalog={catalog ?? { kind: 'loading' }}
          miles={prefersMiles()}
        /></>
      ) : view.kind === 'block' ? (
        <><PlanTabs current="block" /><BlockPage key={`${me.id}:${state.plan?.id ?? 'none'}${view.start ? ':start' : ''}`} initialStarting={view.start} state={state} write={write} busy={busy}
          accountId={me.id} catalog={catalog ?? { kind: 'loading' }} miles={prefersMiles()} reload={reload}
          onEditWorkout={(workoutId) => go({ kind: 'workouts', workoutId })} /></>
      ) : view.kind === 'routes' ? (
        <RouteRecordsPage accountId={me.id} state={state} courseId={view.courseId} activityId={view.activityId} onSignedOut={onSignedOut} />
      ) : view.kind === 'activity' ? (
        <ActivityPage state={state} catalog={catalog?.kind === 'ready' ? catalog.exercises : null} initialKey={view.entryKey}
          accountId={me.id} reload={reload} onSignedOut={onSignedOut} onFeedbackSaved={onFeedbackSaved} />
      ) : view.kind === 'analysis' ? (
        <AnalysisPage accountId={me.id} onSignedOut={onSignedOut} state={state} page={view.page} section={view.section} write={write} busy={busy}
          catalog={catalog ?? { kind: 'loading' }} retryCatalog={() => setCatalog(null)} />
      ) : (
        <><PlanTabs current="schedule" /><PlanPage key={`${me.id}:${state.plan?.id ?? 'none'}`} state={state} write={write} busy={busy} accountId={me.id}
          reload={reload} onSignedOut={onSignedOut} catalog={catalog ?? { kind: 'loading' }}
          buddyToday={(today, scheduled) => <BuddiesToday buddies={buddies} today={today} scheduled={scheduled} />}
          scheduleWorkoutId={view.kind === 'plan' ? view.scheduleWorkoutId : null}
          onScheduled={() => go({ kind: 'plan' })}
          onEditWorkout={(workoutId) => go({ kind: 'workouts', workoutId })} /></>
      )}
    </div>
  );
}
