import { useCallback, useEffect, useRef, useState } from 'react';
import { addDays } from '../../src/calendarProjection';
import { isBuddyInviteCode, type BuddyAction, type BuddyPair, type BuddyState, type BuddyUpdate } from '../../src/buddies';
import { ApiError, SignedOutError, fetchBuddies, previewBuddy, saveBuddyAction, type StateResponse } from './api';

type WithoutID<T> = T extends unknown ? Omit<T, 'id'> : never;
type Intent = WithoutID<BuddyAction>;
type Notice = { kind: 'done' | 'error'; text: string };
type Snapshot = {
  data: BuddyState | null;
  status: 'loading' | 'ready' | 'error' | 'unavailable' | 'saving' | 'unconfirmed';
  notice?: Notice;
};
export type Buddies = Snapshot & {
  attention: number;
  preview: (code: string, signal: AbortSignal) => Promise<string>;
  act: (intent: Intent) => Promise<boolean>;
  refresh: () => void;
  retry: () => void;
};

/** A typed code, or a pasted invite link or message that holds one. */
export function normalizedBuddyCode(text: string): string | null {
  const input = /tresfort\.app\/buddy\/?#([0-9A-Fa-f-]+)/.exec(text)?.[1] ?? text;
  if (/[^A-Fa-f0-9\s-]/.test(input)) return null;
  const code = input.replace(/[\s-]/g, '').toUpperCase();
  return isBuddyInviteCode(code) ? code : null;
}

export function hasRoomForBuddy(data: BuddyState) {
  return data.pairs.filter(pair => pair.role === 'member' || (pair.status === 'pending' && pair.connection_id)).length < 3;
}

/** Only an explicit connection joins two sharing directions. Earlier
 * agreements stay independent, even if the display names match. */
export function buddyContacts(data: BuddyState) {
  type Contact = { id: string; sharing?: BuddyPair; supporting?: BuddyPair };
  const contacts = new Map<string, Contact>();
  for (const pair of data.pairs) {
    if (pair.status !== 'active') continue;
    const id = pair.connection_id ? 'connection:' + pair.connection_id : 'pair:' + pair.id;
    const contact = contacts.get(id) ?? { id };
    if (pair.role === 'member') contact.sharing = pair;
    else contact.supporting = pair;
    contacts.set(id, contact);
  }
  const asked = (c: Contact) => Number(!!c.supporting && wantsPush(c.supporting));
  return [...contacts.values()].sort((a, b) => asked(b) - asked(a));
}

export function canReply(pair: BuddyPair, update: BuddyUpdate): boolean {
  const today = pair.calendar?.date;
  return pair.role === 'member' && pair.status === 'active' && update.pair_id === pair.id
    && update.kind === 'nudge' && !update.reply && !!today
    && (update.day === today || update.day === addDays(today, -1));
}

export function wantsPush(pair: BuddyPair): boolean {
  return pair.role === 'buddy' && pair.status === 'active' && pair.asked_today && pair.nudges_today < 3;
}

/** A count of things someone can answer, never a count of all past events. */
export function attentionCount(data: BuddyState) {
  return data.pairs.reduce((count, pair) => {
    if (pair.role === 'buddy') return count + Number(pair.status === 'pending' || wantsPush(pair));
    return count + data.updates.filter(update => canReply(pair, update)).length;
  }, 0);
}

const saved: Record<Intent['action'], string> = {
  invite: 'Invite link created.', revoke_invite: 'Invite link turned off.', connect: 'Request sent.', confirm: 'Request accepted.',
  request: 'Request sent.', accept: 'Request accepted.', decline: 'Request declined.', cancel: 'Request canceled.',
  end: 'Pairing ended.', settings: 'Sharing saved.', ask: 'You asked for a push.', nudge: 'Push sent.', reply: 'Reply sent.',
};

function rejection(error: ApiError, action: Intent['action']) {
  const code = (error.body as { error?: unknown } | null)?.error;
  switch (code) {
    case 'stale_day': return 'The day changed. Check the current workout before trying again.';
    case 'not_planned': return 'There’s no longer a workout planned for today.';
    case 'buddy_limit': return 'You can have up to three buddies, including pending requests.';
    case 'daily_limit': return action === 'connect' || action === 'request'
      ? 'Wait 24 hours between requests to the same person.' : 'You’ve reached today’s limit. Try again tomorrow.';
    case 'conflict': return 'This pairing or message has changed. Review the latest update.';
    case 'unavailable': return action === 'connect' ? 'This invite has expired or was already used. Ask your friend for a new one.' : 'That person or request is no longer available.';
    default: return 'That change wasn’t accepted. Check your buddies before trying again.';
  }
}

/**
 * One in-memory controller per signed-in Planner. All reads and writes name
 * that account. Navigation or a stale read cannot replace an
 * unanswered write, and a confirmed write can only be followed by a GET.
 */
export function useBuddies(accountId: string, onSignedOut: (error?: unknown) => void, state: StateResponse, view: string): Buddies {
  const [snapshot, set] = useState<Snapshot>({ status: 'loading', data: null });
  const live = useRef(false);
  const read = useRef<AbortController | null>(null);
  const initial = useRef(true);
  const pending = useRef<BuddyAction | null>(null);
  const saving = useRef(false);

  const refresh = useCallback(async (notice?: Notice) => {
    if (!live.current || pending.current) return;
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    set(current => ({ data: current.data, status: 'loading', notice }));
    try {
      const data = await fetchBuddies(accountId, controller.signal);
      if (!controller.signal.aborted) set({ data, status: 'ready', notice });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof SignedOutError) { onSignedOut(error); return; }
      const unavailable = error instanceof ApiError && [403, 404, 501].includes(error.status);
      set({ data: null, status: unavailable ? 'unavailable' : 'error', notice });
    } finally {
      if (read.current === controller) read.current = null;
    }
  }, [accountId, onSignedOut]);

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; initial.current = true; read.current?.abort(); };
  }, []);

  // Load the header once. Recheck when opening Buddies, returning to today's
  // Plan or changing it, without polling every signed-in browser.
  const page = view === 'buddies' ? 'buddies' : view === 'plan' ? state : null;
  useEffect(() => {
    if (initial.current || page) void refresh();
    initial.current = false;
  }, [refresh, page]);

  // Refresh shared changes on return from another tab. A focus event after
  // visibilitychange must not interrupt its GET or an in-flight mutation.
  useEffect(() => {
    function onReturn() {
      if (!document.hidden && !read.current && !pending.current) void refresh();
    }
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [refresh]);

  async function submit(action: BuddyAction) {
    if (saving.current || !live.current) return false;
    saving.current = true;
    pending.current = action;
    read.current?.abort();
    set({ data: snapshot.data, status: 'saving' });
    let notice: Notice;
    try {
      await saveBuddyAction(accountId, action);
      notice = { kind: 'done', text: saved[action.action] };
    } catch (error) {
      if (!live.current) return false;
      if (error instanceof SignedOutError) { onSignedOut(error); return false; }
      if (!(error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408)) {
        set({ data: snapshot.data, status: 'unconfirmed' });
        return false;
      }
      notice = { kind: 'error', text: rejection(error, action.action) };
    } finally {
      saving.current = false;
    }
    if (!live.current) return false;
    pending.current = null;
    await refresh(notice);
    return notice.kind === 'done';
  }

  return {
    ...snapshot,
    attention: snapshot.data ? attentionCount(snapshot.data) : 0,
    preview: async (code, signal) => {
      try {
        return await previewBuddy(accountId, code, signal);
      } catch (error) {
        if (!signal.aborted && live.current && error instanceof SignedOutError) onSignedOut(error);
        throw error;
      }
    },
    refresh: () => void refresh(),
    retry: () => { if (pending.current) void submit(pending.current); },
    act: intent => {
      if (snapshot.status !== 'ready' || read.current || pending.current) return Promise.resolve(false);
      return submit({ ...intent, id: crypto.randomUUID() });
    },
  };
}
