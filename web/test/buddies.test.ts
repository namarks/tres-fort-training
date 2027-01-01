import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BUDDY_SETTINGS, buddyInviteLink, type BuddyAction, type BuddyPair, type BuddyState, type BuddyUpdate } from '../../src/buddies';
import { hashFor, viewFromHash } from '../src/App';
import { BuddiesLink, BuddiesPage, BuddiesToday } from '../src/Buddies';
import { AccountChangedError, fetchBuddies, fetchState, previewBuddy, saveBuddyAction } from '../src/api';
import { forgetBuddyInvite, takeBuddyInvite } from '../src/buddyInviteLink';
import { attentionCount, buddyContacts, canReply, hasRoomForBuddy, normalizedBuddyCode, type Buddies } from '../src/useBuddies';

const today = '2026-12-14';
const mine: BuddyPair = {
  id: 'mine', name: 'Sam Rivera', role: 'member', status: 'active',
  settings: DEFAULT_BUDDY_SETTINGS, asked_today: false, nudges_today: 1,
  calendar: {
    date: today, planned: 1, done: 0,
    today: { status: 'planned', name: 'Core' }, yesterday: { status: 'missed', name: 'Long run' },
  },
};
const supporting: BuddyPair = {
  ...mine, id: 'support', name: 'Alex Reed', role: 'buddy', asked_today: true, nudges_today: 0,
};
const nudge: BuddyUpdate = {
  id: 'nudge', pair_id: mine.id, name: mine.name, day: today, created_at: new Date(2026, 11, 14, 8).getTime(),
  kind: 'nudge', message: 'You got this', reply: null,
};
const empty: BuddyState = { pairs: [], candidates: [], updates: [], invite: null };

function model(pairs: BuddyPair[], updates: BuddyUpdate[] = []): Buddies {
  const data = { ...empty, pairs, updates };
  return { data, status: 'ready', attention: attentionCount(data), preview: vi.fn(), act: vi.fn(), refresh: vi.fn(), retry: vi.fn() };
}
function page(buddies: Buddies) {
  return renderToStaticMarkup(createElement(BuddiesPage, { buddies }));
}
function plan(buddies: Buddies) {
  return renderToStaticMarkup(createElement(BuddiesToday, { buddies, today }));
}

describe('Accountability in the signed-in web app', () => {
  it('routes the utility independently and counts only requests or messages that can be answered', () => {
    expect(viewFromHash('#buddies')).toEqual({ kind: 'buddies' });
    expect(hashFor({ kind: 'buddies' })).toBe('#buddies');
    const pending: BuddyPair = { ...supporting, id: 'request', status: 'pending', calendar: null };
    const buddies = model([
      pending, { ...pending, id: 'out', role: 'member' }, mine, supporting,
      { ...supporting, id: 'done', asked_today: false, nudges_today: 1 },
    ], [nudge, { ...nudge, reply: 'On it' }, { ...nudge, day: '2026-12-12' }, { ...nudge, pair_id: 'ended' }]);
    expect(buddies.attention).toBe(3);
    const html = renderToStaticMarkup(createElement(BuddiesLink, { current: true, attention: buddies.attention }));
    expect(html).toContain('href="#buddies"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('id="buddy-count">3');
    expect(renderToStaticMarkup(createElement(BuddiesLink, { current: false, attention: 0 }))).not.toContain('buddy-count');
  });

  it('surfaces a new push request even after earlier nudges, up to the daily limit', () => {
    const waiting = model([{ ...supporting, nudges_today: 2 }]);
    expect(waiting.attention).toBe(1);
    expect(page(waiting)).toContain('asked for a push');
    expect(page(waiting)).toContain('You got this');
    expect(page(waiting)).not.toContain('Send another');
    const full = model([{ ...supporting, nudges_today: 3 }]);
    expect(full.attention).toBe(0);
    expect(page(full)).not.toContain('asked for a push');
  });

  it('offers codes without shared groups and never projects candidate or group names', () => {
    const candidates = [{ id: 'one', name: 'Taylor Fisher', groups: ['Gym'] }];
    const buddy = { ...model([]), data: { ...empty, candidates } };
    const render = (buddies: Buddies) => renderToStaticMarkup(createElement(BuddiesToday, { buddies, today, scheduled: true }));
    expect(render(buddy)).toContain('href="#buddies/ask"');
    expect(plan(buddy)).toBe('');
    expect(render(model([]))).toContain('href="#buddies/ask"');
    expect(render({ ...buddy, data: { ...empty, invite: undefined } })).toBe('');
    expect(render({ ...buddy, data: { ...empty, pairs: [{ ...mine, status: 'pending' }], candidates } })).toBe('');
    expect(hashFor(viewFromHash('#buddies/ask'))).toBe('#buddies/ask');
    const html = renderToStaticMarkup(createElement(BuddiesPage, { buddies: buddy, ask: true }));
    expect(html).toContain('Create invite link');
    expect(html).toContain('Got an invite?');
    expect(html).toContain('Anyone with the link can see your name and send a request.');
    expect(html).toContain('Workout updates start when you both agree.');
    expect(html).not.toMatch(/Taylor Fisher|Gym|group member/);
  });

  it('normalizes only complete codes and shows the member’s own code only on request', () => {
    const code = 'ABCD0123456789EF';
    expect(normalizedBuddyCode('  abcd-0123 4567-89ef\n')).toBe(code);
    expect(normalizedBuddyCode(buddyInviteLink(code))).toBe(code);
    expect(normalizedBuddyCode(`Be my workout buddy? ${buddyInviteLink(code)} x`)).toBe(code);
    for (const invalid of ['https://app.tresfort.app/buddy#ABCD', '0001', 'GBCD0123456789EF', 'ＡBCD0123456789EF', code + '0', 'ABCD/0123456789EF']) {
      expect(normalizedBuddyCode(invalid)).toBeNull();
    }
    const invite = { id: 'private', code, expires_at: Date.now() + 86_400_000 };
    const buddies = { ...model([]), data: { ...empty, invite } };
    expect(page(buddies)).not.toMatch(/ABCD|Turn off link/);
    const html = renderToStaticMarkup(createElement(BuddiesPage, { buddies, ask: true }));
    expect(html).toContain('https://app.tresfort.app/buddy#ABCD-0123-4567-89EF');
    expect(html).toContain('Anyone with the link can see your name and send a request.');
    expect(html).toContain('Workout updates start when you both agree.');
    expect(html).toContain('Copy invite link');
    expect(html).toContain('Turn off link');
    invite.expires_at = Date.now() - 1;
    const expired = renderToStaticMarkup(createElement(BuddiesPage, { buddies, ask: true }));
    expect(expired).not.toContain('ABCD');
    expect(expired).toContain('Create invite link');
  });

  it('takes a friend’s invite out of the address and keeps it through sign-in until it is answered', () => {
    const code = 'ABCD0123456789EF';
    const store = new Map<string, string>();
    const location = { hash: '#buddies/invite/abcd-0123-4567-89ef', pathname: '/', search: '' };
    vi.stubGlobal('window', {
      location,
      history: { replaceState: (_: unknown, __: string, url: string) => { location.hash = new URL(url, 'https://app.test').hash; } },
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
    });
    expect(viewFromHash(location.hash)).toEqual({ kind: 'buddies', ask: true });
    expect(takeBuddyInvite()).toBe(code);
    expect(location.hash).toBe('#buddies/ask');
    location.hash = '';
    expect(takeBuddyInvite()).toBe(code);
    forgetBuddyInvite();
    expect(takeBuddyInvite()).toBeNull();
    expect(store.size).toBe(0);
    location.hash = '#buddies/invite/nonsense';
    expect(takeBuddyInvite()).toBeNull();
    expect(location.hash).toBe('#buddies/ask');
  });

  it('opens an invite without sending, and never offers a member their own', () => {
    const code = 'ABCD0123456789EF';
    const buddies = model([]);
    const html = renderToStaticMarkup(createElement(BuddiesPage, { buddies, ask: true, invite: code }));
    expect(html).toContain(`value="${code}"`);
    expect(html).not.toContain('Send request');
    expect(buddies.act).not.toHaveBeenCalled();
    const own = { ...model([]), data: { ...empty, invite: { id: 'mine', code, expires_at: Date.now() + 86_400_000 } } };
    const mine = renderToStaticMarkup(createElement(BuddiesPage, { buddies: own, ask: true, invite: code }));
    expect(mine).toContain('This is your own invite');
    expect(mine).not.toContain(`value="${code}"`);
  });

  it('shows one mutual card with both actions without joining unrelated one-way agreements', () => {
    const sharing = { ...mine, connection_id: 'mutual' };
    const support = { ...supporting, name: mine.name, connection_id: 'mutual' };
    const html = page(model([support, sharing], [nudge]));
    expect(html.match(/<article/g)).toHaveLength(1);
    expect(html.match(/End pairing/g)).toHaveLength(1);
    for (const value of ['You support each other', 'Sharing', 'On it', 'Want company?']) expect(html).toContain(value);
    const legacy = { ...supporting, name: mine.name };
    expect(buddyContacts({ ...empty, pairs: [mine, legacy] })).toHaveLength(2);
    expect(hasRoomForBuddy({ ...empty, pairs: [support, sharing, mine] })).toBe(true);
  });

  it('reserves both sides of a private request and requires reviewing sharing before acceptance', () => {
    const incoming: BuddyPair = { ...supporting, connection_id: 'abcdef12-3456-4000-8000-000000000001', status: 'pending', calendar: null };
    const buddies = model([incoming, mine, { ...mine, id: 'second' }]);
    expect(hasRoomForBuddy(buddies.data!)).toBe(false);
    const html = page(buddies);
    expect(html).toContain('>Review<');
    expect(html).toContain('Request #ABCDEF');
    expect(page(model([{ ...incoming, role: 'member' }]))).toContain('Request #ABCDEF');
    expect(html).not.toContain(incoming.connection_id);
    expect(html).toContain('Decline');
    expect(html).not.toMatch(/>Accept|Add a buddy/);
  });

  it('uses full names in Plan for ambiguous first names and numbered member labels', () => {
    const html = plan(model([mine, { ...mine, id: 'second', name: 'Sam Parker' }]));
    expect(html).toContain('Ask Sam Rivera for a push');
    expect(html).toContain('Ask Sam Parker for a push');
    expect(plan(model([{ ...mine, name: 'Member #A2B3C4' }]))).toContain('Ask Member #A2B3C4 for a push');
    expect(plan(model([{ ...mine, connection_id: 'shared' },
      { ...supporting, name: mine.name, connection_id: 'shared' }]))).toContain('Ask Sam for a push');
  });

  it('separates incoming and outgoing requests, and limits invitations to three including pending', () => {
    const pending: BuddyPair = { ...mine, status: 'pending', calendar: null };
    const html = page(model([pending, { ...pending, role: 'buddy', id: 'incoming' }]));
    expect(html).toContain('Accept');
    expect(html).toContain('Decline');
    expect(html).toContain('Cancel request');
    expect(html).toContain('Add a buddy');
    expect(html).not.toContain('Today’s workout');
    expect(html).not.toContain('You got this');
    expect(page(model([mine, { ...pending, id: 'two' }, { ...pending, id: 'three' }]))).not.toContain('Add a buddy');
    expect(plan(model([pending]))).toBe('');
  });

  it('shows only opted-in names, never yesterday’s raw data, and treats rest and silent days identically', () => {
    const hidden = { ...supporting, settings: { ...supporting.settings, names: false } };
    const html = page(model([hidden]));
    expect(html).toContain('Alex Reed asked for a push.');
    expect(html).toContain('This week · 0 of 1 planned day completed');
    expect(html).toContain('Want company?');
    expect(html).not.toMatch(/Core|Long run|missed a workout/);
    expect(page(model([supporting]))).toContain('Core planned today');
    const day = (status: 'silent' | 'rest') => page(model([{ ...supporting,
      calendar: { ...supporting.calendar!, today: { status, name: null } },
    }]));
    expect(day('silent')).toBe(day('rest'));
    expect(page(model([{ ...supporting, nudges_today: 3 }]))).not.toContain('Want company?');
  });

  it('uses the server’s planned day for asks and permits replies to this pair’s nudges from today and yesterday', () => {
    expect(plan(model([mine]))).toContain('Ask Sam for a push');
    expect(plan(model([{ ...mine, asked_today: true }]))).toContain('You asked Sam for a push.');
    expect(plan(model([{ ...mine, calendar: { ...mine.calendar!, date: '2026-12-13' } }]))).toBe('');
    const done: BuddyPair = { ...mine, calendar: { ...mine.calendar!, today: { name: null, status: 'done' } } };
    expect(canReply(done, { ...nudge, day: '2026-12-13' })).toBe(true);
    expect(canReply(done, { ...nudge, day: '2026-12-15' })).toBe(false);
    expect(canReply(supporting, { ...nudge, pair_id: supporting.id })).toBe(false);
    const html = plan(model([done], [nudge]));
    expect(html).not.toContain('Ask Sam');
    expect(html).toContain('On it');
    expect(html).toContain('Not today');
    expect(plan(model([done], [{ ...nudge, reply: 'On it' }]))).toContain('You replied “On it”');
  });

  it('keeps older servers quiet in Plan, distinguishes empty from unavailable, and never offers write retry after an ACK', () => {
    const unavailable: Buddies = { ...model([]), data: null, status: 'unavailable' };
    expect(plan(unavailable)).toBe('');
    expect(page(unavailable)).toContain('isn’t available');
    expect(page(model([]))).toContain('Add a buddy');
    const ack = page({ ...unavailable, status: 'error', notice: { kind: 'done', text: 'Push sent.' } });
    expect(ack).toContain('Push sent.');
    expect(ack).toContain('Refresh buddies');
    expect(ack).not.toContain('Retry same action');
    const uncertain: Buddies = { ...model([mine]), status: 'unconfirmed' };
    expect(plan(uncertain)).toContain('Retry same action');
    expect(page(uncertain)).toContain('Retry same action');
  });
});

describe('Buddy transport', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  const action: BuddyAction = { id: 'intent', action: 'ask', pair_id: 'pair', day: today };

  it('posts private codes only in the request body, requires the reviewed account and returns only a name', async () => {
    const code = 'ABCD0123456789EF';
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ name: 'Alex', unrelated: 'hidden' }))
      .mockResolvedValueOnce(Response.json({ error: 'account_changed' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal('fetch', fetcher);
    const controller = new AbortController();
    await expect(previewBuddy('account', code, controller.signal)).resolves.toBe('Alex');
    expect(fetcher).toHaveBeenCalledWith('/api/buddies/preview', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ code }), signal: controller.signal,
      headers: expect.objectContaining({ 'x-tresfort-account': 'account' }),
    }));
    await expect(previewBuddy('account', code)).rejects.toBeInstanceOf(AccountChangedError);
    await expect(previewBuddy('account', code)).rejects.toThrow('unreadable_buddy_preview');
  });

  it('scopes reads and writes to the account, and sends a browser zone only to Buddies', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json(empty)).mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal('fetch', fetcher);
    await fetchBuddies('test-account');
    await saveBuddyAction('test-account', action);
    await fetchState('test-account');
    for (const call of fetcher.mock.calls.slice(0, 2)) {
      expect(call[0]).toBe('/api/buddies');
      expect(call[1].headers).toMatchObject({
        'x-tresfort-account': 'test-account', 'x-device-tz': Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
    }
    expect(fetcher.mock.calls[1]![1].body).toBe(JSON.stringify(action));
    expect(fetcher.mock.calls[2]![1].headers).not.toHaveProperty('x-device-tz');
  });

  it('omits an unavailable zone and fails closed on changed accounts or unrecognized responses', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: 'account_changed' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ ...empty, invite: { id: 'bad', code: 'invalid', expires_at: 123 } }))
      .mockResolvedValueOnce(new Response('<html />'));
    vi.stubGlobal('fetch', fetcher);
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValueOnce({} as Intl.ResolvedDateTimeFormatOptions);
    await expect(fetchBuddies('old-account')).rejects.toBeInstanceOf(AccountChangedError);
    expect(fetcher.mock.calls[0]![1].headers).not.toHaveProperty('x-device-tz');
    await expect(fetchBuddies('me')).rejects.toThrow('unreadable_buddies');
    await expect(fetchBuddies('me')).rejects.toThrow('unreadable_buddies');
    await expect(saveBuddyAction('me', action)).rejects.toThrow('unconfirmed_buddy_action');
  });
});
