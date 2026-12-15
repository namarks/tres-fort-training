import { useEffect, useRef, useState } from 'react';
import { fetchCoachGrants, fetchPlanHistory } from './api';
import type { ProgramBody } from './blocks';
import { askPrompt, clockText, COACH_ASKS, coachSave, coachSeen, draftPrompt, markCoachSeen, savedWhen } from './coachPrompt';
import { grantName } from './connections';
import type { Workout } from './model';
import { MAX_COACH_WORDS, type CoachHandoff, type NewBlockDraft } from './programmingDrafts';

/**
 * The coach handoff (docs/plans/web-app P2): the member copies a prompt
 * into their own AI app, which saves through its own connection, and this
 * page shows what it saved. Nothing here calls an AI, and every part of
 * the program works without one.
 */

type Apps = { kind: 'loading' } | { kind: 'unknown' } | { kind: 'ready'; names: string[] };

/** The AI apps with access to this account, by name. */
function useCoachApps(accountId: string): Apps {
  const [apps, setApps] = useState<Apps>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    fetchCoachGrants(accountId)
      .then((grants) => { if (live) setApps({ kind: 'ready', names: [...new Set(grants.map((grant) => grantName(grant.client_name)))] }); })
      .catch(() => { if (live) setApps({ kind: 'unknown' }); });
    return () => { live = false; };
  }, [accountId]);
  return apps;
}

const listed = (names: readonly string[]) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** Whether an AI app can reach the plan, and where to connect one. */
function ConnectedLine({ apps }: { apps: Apps }) {
  if (apps.kind === 'loading') return <span className="muted">Checking which AI apps are connected…</span>;
  if (apps.kind === 'unknown') return <span className="muted">Any AI app connected to Très Fort works. <a href="#settings/coach">See your connections in Settings</a>.</span>;
  if (apps.names.length === 0) {
    return <span className="coach-none">No AI app is connected to Très Fort yet. <a href="#settings/coach">Connect one in Settings</a>, or keep building here. Nothing in the program needs it.</span>;
  }
  return <span className="muted">{listed(apps.names)} {apps.names.length === 1 ? 'is' : 'are'} connected to Très Fort. Any connected AI app works.</span>;
}

/** The prompt as composed, or as the member changed it, and its copy. */
function usePrompt(composed: string, onCopied: () => void) {
  const [edited, setEdited] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const text = edited ?? composed;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setFailed(false);
      onCopied();
    } catch {
      // No clipboard access: the text is selected for the member's own copy.
      setFailed(true);
      field.current?.focus();
      field.current?.select();
    }
  };
  return { text, changed: edited !== null, edit: setEdited, reset: () => setEdited(null), copy, failed, field };
}

/** The prompt, to read and change before copying. */
function PromptText({ prompt, label }: { prompt: ReturnType<typeof usePrompt>; label: string }) {
  return (
    <aside className="coach-prompt" aria-label={label}>
      <div className="coach-prompt-head">
        <h3>{label}</h3>
        <span className="muted">Yours to change before you copy</span>
      </div>
      <textarea ref={prompt.field} aria-label={`${label}: the prompt`} value={prompt.text} spellCheck={false}
        onChange={(event) => prompt.edit(event.target.value)} />
      {prompt.changed && (
        <p className="fine muted">You changed this text, so it no longer follows the page.{' '}
          <button type="button" className="link small" onClick={prompt.reset}>Write it again from the page</button>
        </p>
      )}
      {prompt.failed && <p role="alert" className="problem">It couldn’t be copied from here. The text is selected: copy it yourself.</p>}
    </aside>
  );
}

/** Reads the plan again each time the member comes back to the page. */
function useReturnCheck(active: boolean, reload: () => Promise<void>) {
  const last = useRef(0);
  const [checking, setChecking] = useState(false);
  const check = async () => {
    if (Date.now() - last.current < 3000) return;
    last.current = Date.now();
    setChecking(true);
    try { await reload(); } catch { /* The next visit or write reads it again. */ } finally { setChecking(false); }
  };
  const latest = useRef(check);
  latest.current = check;
  useEffect(() => {
    if (!active) return;
    const back = () => { if (document.visibilityState === 'visible') void latest.current(); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => { document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back); };
  }, [active]);
  return { check: () => { last.current = 0; return check(); }, checking };
}

/** The build step's other way through: the member's AI app drafts the program. */
export function CoachDraft({ draft, change, live, miles, accountId, busy, reload }: {
  draft: NewBlockDraft; change: (patch: Partial<NewBlockDraft>) => void; live: readonly Workout[]; miles: boolean;
  accountId: string; busy: boolean; reload: () => Promise<void>;
}) {
  const coach: CoachHandoff = draft.coach ?? { open: true, words: '' };
  const apps = useCoachApps(accountId);
  const prompt = usePrompt(draftPrompt(draft, live, miles, coach.words) ?? '', () => change({ coach: { ...coach, copiedAt: Date.now() } }));
  const returning = useReturnCheck(coach.copiedAt !== undefined, reload);
  return (
    <>
      <h2 id="block-new-title">Have your coach draft it</h2>
      <p className="setup-lead">
        Your AI app gets everything you have filled in so far, plus anything you add here. It saves the program to your plan, and you come back to check each week.
      </p>
      <div className="coach-layout">
        <div className="coach-main">
          <div className="field">
            <label htmlFor="coach-words">Anything else it should know?</label>
            <textarea id="coach-words" rows={3} maxLength={MAX_COACH_WORDS} value={coach.words} disabled={busy}
              placeholder="Three runs a week. Easy runs up to 45 minutes. Keep Monday soccer where it is."
              onChange={(event) => change({ coach: { ...coach, words: event.target.value } })} />
          </div>
          <div className="form-actions">
            <button type="button" className="primary" disabled={busy || !prompt.text.trim()} onClick={() => { void prompt.copy(); }}>Copy the prompt</button>
            <button type="button" className="ghost" disabled={busy} onClick={() => change({ coach: { ...coach, open: false } })}>Back to building it myself</button>
          </div>
          <ol className="coach-steps">
            <li><strong>Paste it into your AI app</strong><ConnectedLine apps={apps} /></li>
            <li><strong>Your coach saves the program</strong>
              <span className="muted">It can ask you questions first. The program starts on the Monday you picked.</span></li>
            <li><strong>Check each week here</strong>
              <span className="muted">This page shows the program once it is saved, marked as your coach’s. Change any week by hand, or end it.</span></li>
          </ol>
          {coach.copiedAt !== undefined && (
            <div className="coach-waiting" role="status">
              <div>
                <strong>Waiting for your coach</strong>
                <span className="muted">Copied at {clockText(coach.copiedAt)}. This page checks for the saved program when you come back to it.</span>
              </div>
              <button type="button" className="ghost small" disabled={busy || returning.checking} onClick={() => { void returning.check(); }}>
                {returning.checking ? 'Checking…' : 'Check now'}
              </button>
            </div>
          )}
        </div>
        <PromptText prompt={prompt} label="What it sends" />
      </div>
    </>
  );
}

/** The newest save of the program, when an AI app made it and the member
 * has not yet said it looks good. */
export function useCoachSave(accountId: string, planId: string, version: number) {
  const storage = () => { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } };
  const [save, setSave] = useState<{ version: number; at: number } | null>(null);
  const [seen, setSeen] = useState(() => coachSeen(storage(), accountId, planId));
  useEffect(() => {
    let live = true;
    fetchPlanHistory(accountId)
      .then((items) => { if (live) setSave(coachSave(items)); })
      // The note is an extra: without the history the program reads as it always has.
      .catch(() => { if (live) setSave(null); });
    return () => { live = false; };
  }, [accountId, planId, version]);
  const dismiss = () => {
    if (!save) return;
    markCoachSeen(storage(), accountId, planId, save.version);
    setSeen(save.version);
  };
  return { save: save && save.version > seen ? save : null, dismiss };
}

/** Says the program on the page is the one an AI app saved. */
export function CoachBanner({ at, onGood, onAsk }: { at: number; onGood: () => void; onAsk: () => void }) {
  return (
    <section className="coach-banner" aria-label="Saved by your coach">
      <span className="coach-tag">Coach</span>
      <div className="coach-banner-text">
        <strong>Your coach saved this program {savedWhen(at)}</strong>
        <span className="muted">Check each week below. Every week stays yours to change by hand.</span>
      </div>
      <div className="form-actions">
        <button type="button" className="ghost" onClick={onGood}>Looks good</button>
        <button type="button" className="ghost" onClick={onAsk}>Ask for a change</button>
      </div>
    </section>
  );
}

/** A change to the saved program, asked of the member's AI app. */
export function AskCoach({ program, workouts, thisWeek, accountId, unsaved, reload, onClose }: {
  program: ProgramBody; workouts: readonly Workout[]; thisWeek: number | null; accountId: string;
  /** Changes on the page not yet saved, which an AI app can't see. */
  unsaved: boolean; reload: () => Promise<void>; onClose: () => void;
}) {
  const [ask, setAsk] = useState('');
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const apps = useCoachApps(accountId);
  const prompt = usePrompt(askPrompt(program, workouts, thisWeek, ask), () => setCopiedAt(Date.now()));
  // Unsaved changes stay put: a newer plan would only ask to review them.
  const returning = useReturnCheck(copiedAt !== null && !unsaved, reload);
  return (
    <section className="panel coach-ask" aria-labelledby="coach-ask-title">
      <h2 id="coach-ask-title">Ask your coach</h2>
      <p className="muted">Pick an ask or write your own, then paste the prompt into your AI app. What it saves shows up here.</p>
      <div className="coach-layout">
        <div className="coach-main">
          <div className="add-chips" role="group" aria-label="Ready-made asks">
            {COACH_ASKS.map((entry) => (
              <button key={entry} type="button" className={ask === entry ? 'add-chip on' : 'add-chip'} aria-pressed={ask === entry}
                onClick={() => setAsk(entry)}>{entry.replace(/\.$/, '')}</button>
            ))}
          </div>
          <div className="field">
            <label htmlFor="coach-ask-words">What do you want changed?</label>
            <textarea id="coach-ask-words" rows={3} maxLength={MAX_COACH_WORDS} value={ask}
              placeholder="Move the long run to Sunday from week 4 on."
              onChange={(event) => setAsk(event.target.value)} />
          </div>
          {unsaved && <p role="status" className="problem">You have changes here that are not saved. Your AI app can’t see them: save or discard them first.</p>}
          <div className="form-actions">
            <button type="button" className="primary" disabled={!prompt.text.trim()} onClick={() => { void prompt.copy(); }}>Copy the prompt</button>
            <button type="button" className="ghost" onClick={onClose}>Close</button>
          </div>
          <p className="coach-line"><ConnectedLine apps={apps} /></p>
          {copiedAt !== null && (
            <div className="coach-waiting" role="status">
              <div>
                <strong>Copied at {clockText(copiedAt)}</strong>
                <span className="muted">Paste it into your AI app. This page reads the program again when you come back to it.</span>
              </div>
              {!unsaved && (
                <button type="button" className="ghost small" disabled={returning.checking} onClick={() => { void returning.check(); }}>
                  {returning.checking ? 'Checking…' : 'Check now'}
                </button>
              )}
            </div>
          )}
        </div>
        <PromptText prompt={prompt} label="What it sends" />
      </div>
    </section>
  );
}
