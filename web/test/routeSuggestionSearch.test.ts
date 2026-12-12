import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountChangedError } from '../src/api';
import { findRouteSuggestions } from '../src/routeSuggestions';

const activities = Array.from({ length: 64 }, (_, i) => ({
  id: 'a-' + i, kind: 'run', date: new Date(Date.UTC(2026, 8, 64 - i)).toISOString().slice(0, 10), source: 'intervals',
}));
const evidence = (i: number) => ({
  activity_id: activities[i]!.id, evidence_hash: 'current', sport: 'run', timing: 'recorded', source: 'recording',
  route: { v: 1, start_ms: 1000, dt: [0, 1000], dlat: [0, 5], dlon: [0, 0], alt: [null, null], breaks: [] },
});
const search = (signal = new AbortController().signal) =>
  findRouteSuggestions(activities, [], 'viewer', signal, vi.fn());
afterEach(() => vi.unstubAllGlobals());

describe('reading activity history for suggestions', () => {
  it('reads only recent distinct eligible activities with the account fence, newest first', async () => {
    const fetcher = vi.fn(async () => Response.json({}, { status: 404 }));
    vi.stubGlobal('fetch', fetcher);
    const inputs = [
      ...['garmin', 'whoop'].map(source => ({ ...activities[0]!, source, id: source })),
      { ...activities[0]!, id: 'deleted', deleted_at: 1 }, { ...activities[0]!, id: 'alias', duplicate_of: 'a-0' },
      { ...activities[0]!, id: 'swim', kind: 'swim' }, activities[0]!, ...activities.slice().reverse(),
    ];
    const signal = new AbortController().signal;
    const result = await findRouteSuggestions(inputs, [], 'viewer', signal, vi.fn());
    expect(result).toMatchObject({ suggestions: [], checked: 60, usable: 0, unavailable: 60, limited: true });
    expect(fetcher).toHaveBeenCalledTimes(60);
    for (let n = 1; n <= 60; n++) {
      expect(fetcher).toHaveBeenNthCalledWith(n, '/api/activities/a-' + (n - 1) + '/route-record-evidence',
        expect.objectContaining({ method: 'GET', signal, headers: expect.objectContaining({ 'x-tresfort-account': 'viewer' }) }));
    }
  });

  it('stops on throttling, distinguishing missing, mismatched and untimed tracks from usable evidence', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ ...evidence(0), timing: 'unavailable' }))
      .mockResolvedValueOnce(Response.json(evidence(0)))
      .mockResolvedValueOnce(Response.json(evidence(2)))
      .mockResolvedValueOnce(Response.json({}, { status: 429 }));
    vi.stubGlobal('fetch', fetcher);
    expect(await search()).toEqual({ suggestions: [], checked: 4, usable: 1, unavailable: 3, limited: true });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('discards a partial search when a different account signs in', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(evidence(0)))
      .mockResolvedValueOnce(Response.json({ error: 'account_changed' }, { status: 409 })));
    await expect(search()).rejects.toBeInstanceOf(AccountChangedError);
  });

  it('cancels both outstanding reads before another batch starts', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn((_url: string, { signal }: RequestInit) => new Promise((_resolve, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason));
    }));
    vi.stubGlobal('fetch', fetcher);
    const pending = search(controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('terminates the in-memory comparison when cancelled', async () => {
    const controller = new AbortController();
    const terminate = vi.fn();
    vi.stubGlobal('Worker', class {
      terminate = terminate;
      postMessage() { controller.abort(); }
    });
    let n = 0;
    vi.stubGlobal('fetch', () => Response.json(evidence(n++)));
    await expect(findRouteSuggestions(activities.slice(0, 3), [], 'viewer', controller.signal, vi.fn()))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(terminate).toHaveBeenCalledOnce();
  });
});
