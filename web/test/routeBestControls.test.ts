import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BestAttemptControls, applyAttemptCorrection } from '../src/RouteRecordsPage';
import { excludeRouteAttempt, exclusionConflictAttempt, type RouteAttempt, type RouteRecordDetail } from '../src/routeRecordsApi';
import { ApiError } from '../src/api';

afterEach(() => vi.unstubAllGlobals());

function attempt(ordinal: number, excluded = false): RouteAttempt {
  return { id: `attempt-${ordinal}`, activity_id: `activity-${ordinal}`, date: '2026-12-12', start_ms: ordinal * 1000,
    end_ms: ordinal * 2000, elapsed_ms: ordinal * 1000, excluded, exclusion_version: 0, evidence_hash: `evidence-${ordinal}` };
}
type Button = ReactElement<{ children: ReactNode; onClick: () => unknown; disabled: boolean }>;
function buttons(node: ReactNode): Button[] {
  return Children.toArray(node).flatMap(child => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return [];
    return child.type === 'button' ? [child as Button] : buttons(child.props.children);
  });
}
function button(node: ReactNode, label: string): Button {
  const found = buttons(node).find(child => child.props.children === label);
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

describe('correcting a best time outside the history page', () => {
  it('excludes the independently returned best even when all 100 listed attempts are faster and excluded', async () => {
    const history = Array.from({ length: 100 }, (_, i) => attempt(i + 1, true));
    const best = attempt(102);
    expect(history.every(row => row.excluded && row.elapsed_ms < best.elapsed_ms)).toBe(true);
    expect(history.some(row => row.id === best.id)).toBe(false);
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ excluded: true, exclusion_version: 1 })));
    vi.stubGlobal('fetch', fetcher);
    const onChange = vi.fn((selected: RouteAttempt, excluded: boolean) => excludeRouteAttempt('course-id', selected, excluded, 'reviewed-member'));
    const controls = BestAttemptControls({ best, exclusions: [], disabled: false, onChange });

    await button(controls, 'Exclude this best time').props.onClick();

    expect(onChange).toHaveBeenCalledWith(best, true, true);
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/route-records/course-id/attempts/attempt-102');
    expect(JSON.parse(fetcher.mock.calls[0]?.[1].body)).toEqual({ excluded: true, expected_evidence_hash: 'evidence-102', expected_exclusion_version: 0 });
    expect(fetcher.mock.calls[0]?.[1].headers['x-tresfort-account']).toBe('reviewed-member');
  });

  it('restores the retained exact attempt after a different best replaces it', async () => {
    const removed = { ...attempt(102, true), exclusion_version: 1 }, replacement = attempt(103);
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ excluded: false, exclusion_version: 2 })));
    vi.stubGlobal('fetch', fetcher);
    const onChange = vi.fn((selected: RouteAttempt, excluded: boolean) => excludeRouteAttempt('course-id', selected, excluded, 'reviewed-member'));
    const controls = BestAttemptControls({ best: replacement, exclusions: [{ attempt: removed, confirmed: true }], disabled: false, onChange });
    const markup = renderToStaticMarkup(controls);
    expect(markup).toContain('Excluded');
    expect(markup).toContain('1:42');

    await button(controls, 'Undo best time exclusion').props.onClick();

    expect(onChange).toHaveBeenCalledWith(removed, false);
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/route-records/course-id/attempts/attempt-102');
    expect(JSON.parse(fetcher.mock.calls[0]?.[1].body)).toEqual({ excluded: false, expected_evidence_hash: 'evidence-102', expected_exclusion_version: 1 });
    expect(fetcher.mock.calls[0]?.[1].headers['x-tresfort-account']).toBe('reviewed-member');
  });

  it('keeps undo available after the last best disappears, including uncertain exclusions', () => {
    const controls = BestAttemptControls({ best: null, exclusions: [{ attempt: attempt(102), confirmed: false }], disabled: false, onChange: vi.fn() });
    expect(renderToStaticMarkup(controls)).toContain('Exclusion requested for');
    expect(button(controls, 'Undo best time exclusion').props.disabled).toBe(false);
    expect(buttons(controls)).toHaveLength(1);
  });

  it('disables best and undo writes while another request or history check is active', () => {
    const controls = BestAttemptControls({ best: attempt(103), exclusions: [{ attempt: attempt(102), confirmed: true }], disabled: true, onChange: vi.fn() });
    expect(buttons(controls)).toHaveLength(2);
    expect(buttons(controls).every(control => control.props.disabled)).toBe(true);
  });
});

describe('exclusion versions and conflict reconciliation', () => {
  it('uses the acknowledged successor in Undo rather than its original reviewed version', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ excluded: true, exclusion_version: 1 })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ excluded: false, exclusion_version: 2 })));
    vi.stubGlobal('fetch', fetcher);
    const excluded = await excludeRouteAttempt('course-id', attempt(102), true, 'reviewed-member');
    const controls = BestAttemptControls({ best: null, exclusions: [{ attempt: excluded, confirmed: true }], disabled: false,
      onChange: (selected, value) => excludeRouteAttempt('course-id', selected, value, 'reviewed-member') });
    await button(controls, 'Undo best time exclusion').props.onClick();
    expect(JSON.parse(fetcher.mock.calls[1]?.[1].body)).toEqual({ excluded: false, expected_evidence_hash: 'evidence-102', expected_exclusion_version: 1 });
  });

  it('keeps the reviewed version on uncertain retries and sends it for a desired-state no-op Undo', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error('lost response')).mockRejectedValueOnce(new Error('lost retry'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ excluded: false, exclusion_version: 1 })));
    vi.stubGlobal('fetch', fetcher);
    const reviewed = Object.freeze(attempt(102));
    await expect(excludeRouteAttempt('course-id', reviewed, true, 'reviewed-member')).rejects.toThrow('lost response');
    await expect(excludeRouteAttempt('course-id', reviewed, true, 'reviewed-member')).rejects.toThrow('lost retry');
    const included = await excludeRouteAttempt('course-id', reviewed, false, 'reviewed-member');
    expect(fetcher.mock.calls[0]?.[1].body).toBe(fetcher.mock.calls[1]?.[1].body);
    expect(JSON.parse(fetcher.mock.calls[2]?.[1].body)).toEqual({ excluded: false, expected_evidence_hash: 'evidence-102', expected_exclusion_version: 0 });
    expect(included).toMatchObject({ excluded: false, exclusion_version: 1 });
  });

  it('does not automatically retry a version conflict and reconciles only the reviewed evidence', async () => {
    const reviewed = attempt(102), current = { ...reviewed, excluded: true, exclusion_version: 1 };
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'conflict', attempt: current }), { status: 409 }));
    vi.stubGlobal('fetch', fetcher);
    let conflict: unknown;
    try { await excludeRouteAttempt('course-id', reviewed, false, 'reviewed-member'); } catch (reason) { conflict = reason; }
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(exclusionConflictAttempt(conflict, reviewed)).toEqual(current);
    expect(exclusionConflictAttempt(new ApiError(409, { attempt: { ...current, id: 'another-attempt' } }), reviewed)).toBeNull();
    expect(exclusionConflictAttempt(new ApiError(409, { attempt: { ...current, evidence_hash: 'new-source-evidence' } }), reviewed)).toBeNull();
    expect(exclusionConflictAttempt(new ApiError(409, { attempt: { ...current, exclusion_version: -1 } }), reviewed)).toBeNull();
  });

  it('rejects unusable acknowledgments instead of supplying an unsafe Undo version', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ excluded: true, exclusion_version: 5 })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ excluded: false, exclusion_version: 1 })));
    vi.stubGlobal('fetch', fetcher);
    await expect(excludeRouteAttempt('course-id', attempt(102), true, 'reviewed-member')).rejects.toThrow('unreadable_exclusion_receipt');
    await expect(excludeRouteAttempt('course-id', attempt(102), true, 'reviewed-member')).rejects.toThrow('unreadable_exclusion_receipt');
  });

  it('updates a confirmed row before refresh without substituting changed source evidence', () => {
    const best = attempt(102);
    const detail = { attempts: [best], best } as RouteRecordDetail;
    const corrected = { ...best, excluded: true, exclusion_version: 1 };
    expect(applyAttemptCorrection(detail, corrected)).toMatchObject({ attempts: [corrected], best: null });
    expect(applyAttemptCorrection(detail, { ...corrected, evidence_hash: 'different-source' })).toEqual(detail);
    const controls = BestAttemptControls({ best, exclusions: [{ attempt: { ...best, exclusion_version: 2 }, confirmed: true }], disabled: false, onChange: vi.fn() });
    expect(renderToStaticMarkup(controls)).toContain('Currently included:');
  });
});
