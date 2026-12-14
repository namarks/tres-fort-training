import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BUDDY_SETTINGS, type BuddyAction, type BuddyPair, type BuddyState, type BuddyUpdate } from '../../src/buddies';
import { hashFor, viewFromHash } from '../src/App';
import { BuddiesLink, BuddiesPage, BuddiesToday } from '../src/Buddies';
import { AccountChangedError, fetchBuddies, fetchState, saveBuddyAction } from '../src/api';
import { attentionCount, canReply, type Buddies } from '../src/useBuddies';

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
const empty: BuddyState = { pairs: [], candidates: [], updates: [] };

function model(pairs: BuddyPair[], updates: BuddyUpdate[] = []): Buddies {
  const data = { ...empty, pairs, updates };
  return { data, status: 'ready', attention: attentionCount(data), act: vi.fn(), refresh: vi.fn(), retry: vi.fn() };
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
      { ...supporting, id: 'done', nudges_today: 1 },
    ], [nudge, { ...nudge, reply: 'On it' }, { ...nudge, day: '2026-12-12' }, { ...nudge, pair_id: 'ended' }]);
    expect(buddies.attention).toBe(3);
    const html = renderToStaticMarkup(createElement(BuddiesLink, { current: true, attention: buddies.attention }));
    expect(html).toContain('href="#buddies"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('id="buddy-count">3');
    expect(renderToStaticMarkup(createElement(BuddiesLink, { current: false, attention: 0 }))).not.toContain('buddy-count');
  });

  it('opens the group picker from a scheduled day only when a buddy can be invited', () => {
    const candidates = [{ id: 'one', name: 'Taylor Fisher', groups: ['Gym'] }];
    const buddy = { ...model([]), data: { ...empty, candidates } };
    const render = (buddies: Buddies) => renderToStaticMarkup(createElement(BuddiesToday, { buddies, today, scheduled: true }));
    expect(render(buddy)).toContain('href="#buddies/ask"');
    expect(plan(buddy)).toBe('');
    expect(render(model([]))).toBe('');
    expect(render({ ...buddy, data: { ...empty, pairs: [{ ...mine, status: 'pending' }], candidates } })).toBe('');
    expect(hashFor(viewFromHash('#buddies/ask'))).toBe('#buddies/ask');
    const html = renderToStaticMarkup(createElement(BuddiesPage, { buddies: buddy, ask: true }));
    expect(html).toContain('Choose Taylor Fisher');
    expect(html).toContain('Gym');
  });

  it('separates incoming and outgoing requests, and limits invitations to three including pending', () => {
    const pending: BuddyPair = { ...mine, status: 'pending', calendar: null };
    const html = page(model([pending, { ...pending, role: 'buddy', id: 'incoming' }]));
    expect(html).toContain('Accept');
    expect(html).toContain('Decline');
    expect(html).toContain('Cancel request');
    expect(html).toContain('Ask a buddy');
    expect(html).not.toContain('Today’s workout');
    expect(html).not.toContain('You got this');
    expect(page(model([mine, { ...pending, id: 'two' }, { ...pending, id: 'three' }]))).not.toContain('Ask a buddy');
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
    expect(page(model([]))).toContain('Ask a buddy');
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
      .mockResolvedValueOnce(new Response('<html />'));
    vi.stubGlobal('fetch', fetcher);
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValueOnce({} as Intl.ResolvedDateTimeFormatOptions);
    await expect(fetchBuddies('old-account')).rejects.toBeInstanceOf(AccountChangedError);
    expect(fetcher.mock.calls[0]![1].headers).not.toHaveProperty('x-device-tz');
    await expect(fetchBuddies('me')).rejects.toThrow('unreadable_buddies');
    await expect(saveBuddyAction('me', action)).rejects.toThrow('unconfirmed_buddy_action');
  });
});
