import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StateActivity } from '../src/api';
import { RouteSuggestionsPanel, type SuggestionResult } from '../src/RouteSuggestionsPanel';
import { fetchRouteRecords } from '../src/routeRecordsApi';

function panel(result: SuggestionResult | null, kinds = ['run', 'run', 'run']) {
  const activities = kinds.map((kind, i) => ({ id: `private-activity-${i}`, kind, date: '2026-12-10', name: 'Park intervals' }) as StateActivity);
  return renderToStaticMarkup(createElement(RouteSuggestionsPanel, {
    accountId: 'viewer', activities, miles: false, courses: [], nextCursor: null, result,
    onSignedOut: vi.fn(), onResult: vi.fn(), onReview: vi.fn(),
  }));
}
afterEach(() => vi.unstubAllGlobals());

describe('private route suggestions', () => {
  it('requires three activities in the same sport before offering a search', () => {
    expect(panel(null, ['run', 'ride', 'ride'])).toContain('disabled=""');
    expect(panel(null, ['ride', 'ride', 'ride'])).not.toContain('disabled=""');
  });

  it('separates missing timing from a completed search with no new paths', () => {
    const empty = { suggestions: [], checked: 4, usable: 2, unavailable: 2, limited: true };
    const partial = panel(empty);
    expect(partial).toContain('2 unavailable');
    expect(partial).toContain('Only part of your history was checked');
    expect(partial).toContain('Too few timed routes');
    expect(partial).not.toContain('Review segment');
    const complete = panel({ ...empty, usable: 4, unavailable: 0, limited: false });
    expect(complete).toContain('No new repeated segments');
    expect(complete).not.toContain('unavailable');
  });

  it('previews results without embedding an activity link, fingerprint or raw coordinates', () => {
    const html = panel({
      checked: 5, usable: 4, unavailable: 1, limited: false,
      suggestions: [{
        activity_id: 'private-activity-0', evidence_hash: 'private-fingerprint', sport: 'run',
        selection: { kind: 'section', track_index: 0, start_m: 50, end_m: 550 },
        course: { kind: 'section', distance_m: 500, points: [{ lat: 37.112345, lon: -120 }, { lat: 37.112345, lon: -119.99436 }] },
        activity_count: 3, best_ms: 117000,
      }],
    });
    expect(html).toContain('0.50 km · Section · 3 runs');
    expect(html).toContain('Park intervals');
    expect(html).toContain('0.05–0.55 km');
    expect(html).toContain('Eastbound');
    expect(html).not.toContain('bound stretch');
    expect(html).toContain('suggestion-map');
    expect(html).toContain('>S</text>');
    expect(html).toContain('>F</text>');
    expect(html).toContain('Fastest in this search');
    expect(html).toContain('1:57');
    expect(html).toContain('Review segment');
    expect(html).not.toMatch(/private-activity|private-fingerprint|37\.112345|href=|Save segment/);
  });

  it('keeps saved segment pagination account-bound and cancellable', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ courses: [], next_cursor: null })));
    vi.stubGlobal('fetch', fetcher);
    const { signal } = new AbortController();
    await fetchRouteRecords('viewer', 'page/two', signal);
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/route-records?cursor=page%2Ftwo');
    expect(fetcher.mock.calls[0]?.[1].headers['x-tresfort-account']).toBe('viewer');
    expect(fetcher.mock.calls[0]?.[1].signal).toBe(signal);
  });
});
