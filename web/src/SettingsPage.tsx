import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  connectionWrites,
  fetchCoachGrants,
  fetchMe,
  fetchSignIns,
  fetchWhoopStatus,
  removeGoogleSignIn,
  SignedOutError,
  type CoachGrant,
  type ConnectProvider,
  type Me,
  type WhoopStatus,
} from './api';
import { SHARED_DATA } from './coachApproval';
import {
  APP_STORE_URL,
  claudeInstallUrl,
  CONNECT_GUIDE_URL,
  grantName,
  intervalsLine,
  MCP_URL,
  startErrorText,
  whenText,
  whoopLine,
  type ConnectionLine,
} from './connections';
import { AppleLogo, GoogleLogo, useGoogleSignIn } from './App';
import { SIGN_IN_HASH, signInResultFrom, signInRows, type SignInIdentity } from './signInMethods';
import './settings.css';

export type SettingsSection = 'connections' | 'coach' | 'sign-in';

/**
 * Settings (owner, 2026-11-21: the web had no place to connect AI or any
 * integration). Connections connects intervals.icu (where Zwift rides come
 * from) and WHOOP from the web, and says plainly that Apple Health connects
 * on the iPhone. AI coach lists and removes AI apps' access and starts the
 * same connect flow as the iPhone. Sign-in methods adds Apple or Google to
 * the account (for the Android app, 2026-11-29). Garmin stays hidden here
 * until it opens to members.
 */
export function SettingsPage({ accountId, section, refresh, onSignedOut }: {
  /** The account this tab shows; every read and write is bound to it. */
  accountId: string;
  section: SettingsSection;
  /** Bumped after a connection finishes, so statuses are read again. */
  refresh: number;
  onSignedOut: (error?: unknown) => void;
}) {
  return (
    <main className="settings-page">
      <nav className="settings-nav" aria-label="Settings">
        <p className="kicker">Settings</p>
        <a href="#settings/connections" aria-current={section === 'connections' ? 'page' : undefined}>Connections</a>
        <a href="#settings/coach" aria-current={section === 'coach' ? 'page' : undefined}>AI coach</a>
        <a href={SIGN_IN_HASH} aria-current={section === 'sign-in' ? 'page' : undefined}>Sign-in methods</a>
      </nav>
      <div className="settings-body">
        {section === 'connections'
          ? <ConnectionsSettings accountId={accountId} refresh={refresh} onSignedOut={onSignedOut} />
          : section === 'coach'
            ? <CoachSettings accountId={accountId} onSignedOut={onSignedOut} />
            : <SignInSettings accountId={accountId} onSignedOut={onSignedOut} />}
      </div>
    </main>
  );
}

type Loaded<T> = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; value: T };

/** The member's connection statuses, read fresh (GET /api/me and /api/me/whoop). */
export function useConnectionStatus(accountId: string, refresh: number, onSignedOut: (error?: unknown) => void) {
  const [me, setMe] = useState<Loaded<Me>>({ kind: 'loading' });
  const [whoop, setWhoop] = useState<Loaded<WhoopStatus>>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    fetchMe(accountId).then((value) => live && setMe({ kind: 'ready', value }))
      .catch((error: unknown) => { if (!live) return; if (error instanceof SignedOutError) onSignedOut(error); else setMe({ kind: 'error' }); });
    fetchWhoopStatus(accountId).then((value) => live && setWhoop({ kind: 'ready', value }))
      .catch((error: unknown) => { if (!live) return; if (error instanceof SignedOutError) onSignedOut(error); else setWhoop({ kind: 'error' }); });
    return () => { live = false; };
  }, [accountId, refresh, tick, onSignedOut]);
  return { accountId, me, whoop, reload: useCallback(() => setTick((value) => value + 1), []) };
}

function ConnectionsSettings({ accountId, refresh, onSignedOut }: { accountId: string; refresh: number; onSignedOut: (error?: unknown) => void }) {
  const status = useConnectionStatus(accountId, refresh, onSignedOut);
  return (
    <section aria-labelledby="connections-title">
      <h1 id="connections-title">Connections</h1>
      <p className="muted">Import workouts from other apps. All connections are optional.</p>
      <ConnectionRows status={status} onSignedOut={onSignedOut} detailed />
      <details className="panel settings-more">
        <summary>Other apps and devices</summary>
        <p><strong>Zwift:</strong> connect intervals.icu above, then link Zwift in intervals.icu’s own settings. Rides arrive with their power and heart rate.</p>
        <p><strong>A watch or bike computer:</strong> most sync to intervals.icu or Apple Health. You can also add a .fit file from the iPhone app.</p>
      </details>
      <p className="fine">Your group never sees your routes or heart rate.</p>
    </section>
  );
}

/**
 * intervals.icu, WHOOP and Apple Health, as rows. Shared by Settings and the
 * first-run setup, which shows them without the sync and disconnect controls.
 */
export function ConnectionRows({ status, onSignedOut, detailed = false, onLeaving }: {
  status: ReturnType<typeof useConnectionStatus>;
  onSignedOut: (error?: unknown) => void;
  /** Settings shows sync, disconnect and the group-sharing switch. */
  detailed?: boolean;
  /** Told just before the page leaves for a provider's sign-in. */
  onLeaving?: () => void;
}) {
  const [working, setWorking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { accountId, me, whoop, reload } = status;
  const intervals = me.kind === 'ready' ? me.value.intervals : me.kind === 'error' ? null : undefined;
  const whoopStatus = whoop.kind === 'ready' ? whoop.value : whoop.kind === 'error' ? null : undefined;

  const run = async (key: string, action: () => Promise<unknown>, failure: string) => {
    setWorking(key); setProblem(null);
    try { await action(); reload(); }
    catch (error) {
      if (error instanceof SignedOutError) onSignedOut(error);
      else setProblem(failure);
    } finally { setWorking(null); }
  };
  const connect = async (provider: ConnectProvider) => {
    setWorking(`${provider}-connect`); setProblem(null);
    try {
      const { authorize_url: target } = await connectionWrites.start(provider, accountId);
      const url = new URL(target);
      if (url.protocol !== 'https:') throw new Error('unexpected_authorize_url');
      onLeaving?.();
      window.location.assign(url.toString());
    } catch (error) {
      setWorking(null);
      if (error instanceof SignedOutError) onSignedOut(error);
      else setProblem(error instanceof ApiError ? startErrorText(provider, error.status, error.body) : startErrorText(provider, 0, null));
    }
  };

  const intervalsState = intervals === undefined ? null : intervalsLine(intervals);
  const whoopState = whoopStatus === undefined ? null : whoopLine(whoopStatus);
  return (
    <div className="connection-rows">
      <span className="kicker">Activity sources</span>
      <ConnectionRow logo="i.i" tone="intervals" name="intervals.icu" line={intervalsState}>
        {intervalsState && <ProviderActions line={intervalsState} name="intervals.icu" detailed={detailed} working={working} provider="intervals"
          onConnect={() => connect('intervals')}
          onSync={intervals ? () => run('intervals-sync', () => connectionWrites.syncIntervals(intervals.credential_generation, accountId), 'intervals.icu couldn’t sync just now. Try again in a minute.') : undefined}
          onDisconnect={() => run('intervals-disconnect', () => connectionWrites.disconnectIntervals(accountId), 'intervals.icu couldn’t be disconnected. Try again.')} />}
      </ConnectionRow>
      <ConnectionRow logo="W" tone="whoop" name="WHOOP" line={whoopState}>
        {whoopState && <ProviderActions line={whoopState} name="WHOOP" detailed={detailed} working={working} provider="whoop"
          onConnect={() => connect('whoop')}
          onSync={() => run('whoop-sync', () => connectionWrites.syncWhoop(accountId), 'WHOOP couldn’t sync just now. Try again in a minute.')}
          onDisconnect={() => run('whoop-disconnect', () => connectionWrites.disconnectWhoop(accountId), 'WHOOP couldn’t be disconnected. Try again.')} />}
      </ConnectionRow>
      <ConnectionRow logo="♥" tone="health" name="Apple Health" phone
        line={{ state: 'unavailable', text: 'Connect in the iPhone app.' }}
        help={<details className="settings-shared">
          <summary>How to connect</summary>
          <p className="fine">Open Très Fort on your iPhone, then Profile → Connections → Apple Health.</p>
        </details>}>
        <a className="ghost small button-link" href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">Get the iPhone app</a>
      </ConnectionRow>
      {detailed && me.kind === 'ready' && <>
        <label className="check settings-switch">
          <input type="checkbox" aria-describedby="health-sharing-help" checked={!!me.value.health?.sharing_in_group} disabled={working !== null}
            onChange={(event) => run('health', () => connectionWrites.setHealthSharing(event.target.checked, accountId), 'That setting didn’t save. Try again.')} />
          Share my Apple Health and Health Connect workouts with my groups
        </label>
        <p className="muted" id="health-sharing-help">When this is on, Apple Health and Health Connect imports also
          count toward workout completion for Buddies. Your buddies see only the completion status from these imports.</p>
      </>}
      {problem && <p className="problem" role="alert">{problem}</p>}
    </div>
  );
}

function ConnectionRow({ logo, tone, name, line, phone, help, children }: {
  logo: string; tone: string; name: string; line: ConnectionLine | null; phone?: boolean; help?: React.ReactNode; children?: React.ReactNode;
}) {
  return (
    <div className={`connection-row${phone ? ' phone' : ''}`} role="group" aria-label={name}>
      <span className={`connection-logo ${tone}`} aria-hidden="true">{logo}</span>
      <div className="connection-text">
        <strong>{name}</strong>
        <small className={line ? `connection-${line.state}` : undefined}>{line ? line.text : 'Checking…'}</small>
        {help}
      </div>
      <div className="connection-actions">{children}</div>
    </div>
  );
}

function ProviderActions({ line, name, provider, detailed, working, onConnect, onSync, onDisconnect }: {
  line: ConnectionLine; name: string; provider: ConnectProvider; detailed: boolean; working: string | null;
  onConnect: () => void; onSync?: () => void; onDisconnect: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const busy = working !== null;
  if (line.state === 'unavailable') return null;
  if (line.state === 'unknown') return null;
  const connectButton = <button type="button" className="ghost connect" disabled={busy} onClick={onConnect}
    aria-label={`${line.state === 'reconnect' ? 'Reconnect' : 'Connect'} ${name}`}>
    {working === `${provider}-connect` ? 'Opening…' : line.state === 'reconnect' ? 'Reconnect' : 'Connect'}
  </button>;
  if (line.state === 'disconnected') return connectButton;
  // A connection that needs reconnecting can still be removed without it.
  if (line.state === 'reconnect' && !detailed) return connectButton;
  if (!detailed) return <span className="connection-done">✓ Connected</span>;
  if (confirming) {
    return <span className="connection-confirm">
      <span className="fine">Stop bringing in {name} workouts?</span>
      <button type="button" className="ghost small danger" disabled={busy} onClick={() => { setConfirming(false); onDisconnect(); }}>Disconnect</button>
      <button type="button" className="ghost small" onClick={() => setConfirming(false)}>Keep</button>
    </span>;
  }
  if (line.state === 'reconnect') {
    return <>
      {connectButton}
      <button type="button" className="ghost small danger" disabled={busy} onClick={() => setConfirming(true)} aria-label={`Disconnect ${name}`}>Disconnect</button>
    </>;
  }
  return <>
    {onSync && <button type="button" className="ghost small" disabled={busy} onClick={onSync} aria-label={`Sync ${name} now`}>
      {working === `${provider}-sync` ? 'Syncing…' : 'Sync now'}</button>}
    <button type="button" className="ghost small danger" disabled={busy} onClick={() => setConfirming(true)} aria-label={`Disconnect ${name}`}>Disconnect</button>
  </>;
}

// ---- AI coach -----------------------------------------------------------------

function CoachSettings({ accountId, onSignedOut }: { accountId: string; onSignedOut: (error?: unknown) => void }) {
  const [grants, setGrants] = useState<Loaded<CoachGrant[]>>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  const [working, setWorking] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    fetchCoachGrants(accountId).then((value) => live && setGrants({ kind: 'ready', value }))
      .catch((error: unknown) => { if (!live) return; if (error instanceof SignedOutError) onSignedOut(error); else setGrants({ kind: 'error' }); });
    return () => { live = false; };
  }, [accountId, tick, onSignedOut]);
  const remove = async (grantId: string | null) => {
    setWorking(grantId ?? 'all'); setProblem(null); setConfirming(null);
    try {
      if (grantId) await connectionWrites.removeCoachGrant(grantId, accountId);
      else await connectionWrites.removeAllCoachGrants(accountId);
      setTick((value) => value + 1);
    } catch (error) {
      if (error instanceof SignedOutError) onSignedOut(error);
      else setProblem('That didn’t go through. Nothing was removed; try again.');
    } finally { setWorking(null); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(MCP_URL); setCopied(true); } catch { setCopied(false); }
  };
  const list = grants.kind === 'ready' ? grants.value : [];

  return (
    <section aria-labelledby="coach-title">
      <h1 id="coach-title">AI coach</h1>
      <p className="muted">Connect an AI app to review your training and update your plan when you ask. This is optional.</p>

      <div className="panel settings-panel">
        <p className="kicker">Connected apps</p>
        {grants.kind === 'loading' && <p className="muted">Checking…</p>}
        {grants.kind === 'error' && <p role="alert" className="problem">Your AI connections couldn’t be read. Refresh to try again.</p>}
        {grants.kind === 'ready' && list.length === 0 && <p className="muted">No AI app has access.</p>}
        <ul className="grant-list">
          {list.map((grant) => (
            <li key={grant.id}>
              <div>
                <strong>{grantName(grant.client_name)}</strong>
                <small className="muted">Connected {whenText(grant.created_at)}{grant.last_refreshed_at ? ` · last used ${whenText(grant.last_refreshed_at)}` : ''}</small>
              </div>
              {confirming === grant.id
                ? <span className="connection-confirm">
                  <button type="button" className="ghost small danger" disabled={working !== null} onClick={() => remove(grant.id)}>Remove access</button>
                  <button type="button" className="ghost small" onClick={() => setConfirming(null)}>Keep</button>
                </span>
                : <button type="button" className="ghost small danger" disabled={working !== null}
                  aria-label={`Remove ${grantName(grant.client_name)}`} onClick={() => setConfirming(grant.id)}>Remove</button>}
            </li>
          ))}
        </ul>
        {list.length > 1 && (confirming === 'all'
          ? <p className="connection-confirm"><span className="fine">Every AI app loses access right away. Your training stays.</span>
            <button type="button" className="ghost small danger" disabled={working !== null} onClick={() => remove(null)}>Disconnect all</button>
            <button type="button" className="ghost small" onClick={() => setConfirming(null)}>Keep</button></p>
          : <button type="button" className="ghost small" disabled={working !== null} onClick={() => setConfirming('all')}>Disconnect all AI apps</button>)}
        {problem && <p className="problem" role="alert">{problem}</p>}
      </div>

      <div className="panel settings-panel">
        <p className="kicker">Connect an app</p>
        <ul className="grant-list connect-list">
          <li>
            <div><strong>Claude</strong><small className="muted">Opens Claude with Très Fort filled in. Add it there, then allow access on the Très Fort page it opens.</small></div>
            <a className="ghost button-link" href={claudeInstallUrl()} target="_blank" rel="noopener noreferrer">Connect Claude</a>
          </li>
          <li>
            <div><strong>ChatGPT</strong><small className="muted">Step-by-step on the Très Fort website.</small></div>
            <a className="ghost button-link" href={`${CONNECT_GUIDE_URL}#chatgpt`} target="_blank" rel="noopener noreferrer">Open the guide</a>
          </li>
          <li>
            <div><strong>Another app</strong><small className="muted">Any app that supports MCP with OAuth sign-in. Paste this address.</small></div>
          </li>
        </ul>
        <div className="url-copy">
          <code>{MCP_URL}</code>
          <button type="button" className="ghost small" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
        <details className="settings-shared">
          <summary>What a connected app can see</summary>
          <ul>{SHARED_DATA.map((line) => <li key={line}>{line}</li>)}</ul>
          <p className="fine">It can also change your plan and record training when you ask. It can’t see your Sign in with Apple email, your routes or heart-rate readings, or your Apple Health weight. Your AI app handles what it reads under its own terms.</p>
        </details>
      </div>
    </section>
  );
}

// ---- Sign-in methods ------------------------------------------------------------

function SignInSettings({ accountId, onSignedOut }: { accountId: string; onSignedOut: (error?: unknown) => void }) {
  const [identities, setIdentities] = useState<Loaded<SignInIdentity[]>>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  const [removing, setRemoving] = useState<'confirm' | 'working' | null>(null);
  // A return from Apple or Google, read once and taken out of the address.
  const [result, setResult] = useState(() => signInResultFrom(window.location.hash));
  const googleOffered = useGoogleSignIn();
  useEffect(() => {
    if (window.location.hash !== SIGN_IN_HASH && signInResultFrom(window.location.hash)) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${SIGN_IN_HASH}`);
    }
  }, []);
  useEffect(() => {
    let live = true;
    fetchSignIns(accountId).then((value) => live && setIdentities({ kind: 'ready', value }))
      .catch((error: unknown) => { if (!live) return; if (error instanceof SignedOutError) onSignedOut(error); else setIdentities({ kind: 'error' }); });
    return () => { live = false; };
  }, [accountId, tick, onSignedOut]);
  const removeGoogle = async () => {
    setRemoving('working'); setResult(null);
    try {
      await removeGoogleSignIn(accountId);
      setResult({ kind: 'done', text: 'Google removed. Sign in with Apple from now on.' });
      setTick((value) => value + 1);
    } catch (error) {
      if (error instanceof SignedOutError) onSignedOut(error);
      else setResult({ kind: 'error', text: 'Google couldn’t be removed. Nothing changed; try again.' });
    } finally { setRemoving(null); }
  };
  const rows = identities.kind === 'ready' ? signInRows(identities.value, googleOffered) : [];
  const hasApple = rows.some((row) => row.provider === 'apple' && row.added);

  return (
    <section aria-labelledby="sign-in-title">
      <h1 id="sign-in-title">Sign-in methods</h1>
      <p className="muted">Each one signs in to this same account, with the same plan and history.</p>
      {result && <p className={result.kind === 'done' ? 'fine' : 'problem'} role={result.kind === 'done' ? 'status' : 'alert'}>{result.text}</p>}
      {identities.kind === 'loading' && <p className="muted">Checking…</p>}
      {identities.kind === 'error' && <p role="alert" className="problem">Your sign-ins couldn’t be read. Refresh to try again.</p>}
      <div className="connection-rows">
        {rows.map((row) => (
          <div key={row.provider} className="connection-row" role="group" aria-label={row.name}>
            <span className="connection-logo sign-in" aria-hidden="true">{row.provider === 'apple' ? <AppleLogo /> : <GoogleLogo />}</span>
            <div className="connection-text">
              <strong>{row.name}</strong>
              <small>{row.added ? (row.email ?? 'Added') : 'Not added'}</small>
            </div>
            <div className="connection-actions">
              {row.addHref && <a className="ghost connect button-link" href={row.addHref}>Add {row.name}</a>}
              {row.removable && (removing === 'confirm'
                ? <span className="connection-confirm">
                  <span className="fine">Stop signing in with Google?</span>
                  <button type="button" className="ghost small danger" onClick={removeGoogle}>Remove</button>
                  <button type="button" className="ghost small" onClick={() => setRemoving(null)}>Keep</button>
                </span>
                : <button type="button" className="ghost small danger" disabled={removing !== null}
                  aria-label="Remove Google sign-in" onClick={() => setRemoving('confirm')}>
                  {removing === 'working' ? 'Removing…' : 'Remove'}
                </button>)}
              {row.added && !row.removable && <span className="connection-done">✓ Added</span>}
            </div>
          </div>
        ))}
      </div>
      {identities.kind === 'ready' && !hasApple && (
        <p className="fine">The iPhone app signs in with Apple only. Add Apple to use this account there.</p>
      )}
      <p className="fine">A sign-in that already belongs to another Très Fort account can’t be added here.</p>
    </section>
  );
}
