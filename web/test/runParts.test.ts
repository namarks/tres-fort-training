import { describe, expect, it } from 'vitest';
import { activityCardStats, activityTitle, buildHistory, findHighlights, findRecords } from '../src/activity';
import { activityFacts } from '../src/ActivityPage';
import type { StateActivity, StateResponse } from '../src/api';
import { effortText, partRows, partTitle, runPaces, type RunPart } from '../src/runParts';

/** Two miles run at 8:00, then a mile walked at 18:00. Fictional. */
const PARTS: RunPart[] = [
  { kind: 'run', start_s: 0, moving_s: 960, distance_m: 3218.7 },
  { kind: 'walk', start_s: 960, moving_s: 1080, distance_m: 1609.3 },
];

function run(id: string, overrides: Partial<StateActivity> = {}): StateActivity {
  return {
    id, user_id: 'u1', source: 'recording', external_id: id, date: '2026-10-24', kind: 'run', sport: 'run', name: 'Run',
    moving_time_sec: 2040, elapsed_time_sec: 2040, distance_m: 4828, average_hr: 150, load_method: null,
    effective_load: null, training_load: null, synced_at: 0, deleted_at: null, run_parts: JSON.stringify(PARTS), pace_basis: null,
    ...overrides,
  } as StateActivity;
}

const walk = (overrides: Partial<StateActivity> = {}) => run('walk', {
  moving_time_sec: 11_000, distance_m: 16_093,
  run_parts: JSON.stringify([{ kind: 'walk', start_s: 0, moving_s: 11_000, distance_m: 16_093 }]), ...overrides,
});

const history = (activities: StateActivity[]) => buildHistory({
  plan: null, plan_version: 0, sessions: [], sets: [], external_events: [], external_activities: activities, activities: [],
} as StateResponse, '2026-10-24', true);

describe('a partly walked run on the web', () => {
  it('leads with the running pace and keeps the whole run\'s distance and time', () => {
    const [entry] = history([run('r1')]);
    expect(entry).toMatchObject({ title: 'Run', category: 'runs', meters: 4828, seconds: 2040 });
    expect(entry!.details).toEqual(['3.0 mi', '34m', '8:00 /mi running']);
    expect(activityCardStats(run('r1'), true).slice(0, 3)).toEqual([
      { label: 'Distance', value: '3.0 mi' }, { label: 'Time', value: '34:00' }, { label: 'Running pace', value: '8:00 /mi' },
    ]);
    const paces = runPaces(run('r1'))!;
    expect(effortText(paces.running!, true)).toBe('2.00 mi · 16:00 · 8:00 /mi');
    expect(partRows(paces.parts, true).map((r) => [r.title, r.figures])).toEqual([
      ['Run', '2.00 mi · 16:00 · 8:00 /mi'], ['Cool-down walk', '1.00 mi · 18:00 · 18:00 /mi'],
    ]);
  });

  it('follows the member\'s choice, and leaves a steady run alone', () => {
    for (const activity of [run('a', { pace_basis: 'whole' }), run('b', { run_parts: null }), run('c', { run_parts: '{' }),
      run('d', { run_parts: undefined, pace_basis: undefined }), run('e', { kind: 'ride' })]) {
      expect(runPaces(activity)).toBeNull();
    }
    expect(history([run('a', { pace_basis: 'whole' })])[0]!.details).toEqual(['3.0 mi', '34m', '11:20 /mi']);
  });

  it('shows a recording walked throughout as a walk', () => {
    expect(activityTitle(walk())).toBe('Walk');
    expect(activityTitle(walk({ name: 'Forest Park' }))).toBe('Forest Park');
    expect(activityTitle(walk({ pace_basis: 'whole' }))).toBe('Run');
    expect(history([walk()])[0]).toMatchObject({ category: 'walks', activityKind: 'walk', details: ['10.0 mi', '3h 3m', '18:20 /mi'] });
    expect(activityFacts(walk(), true)).toContainEqual({ label: 'Walking pace', value: '18:20 /mi' });
  });

  it('names parts by where they sit', () => {
    const part = (kind: RunPart['kind'], seconds: number, mps: number): RunPart =>
      ({ kind, start_s: 0, moving_s: seconds, distance_m: seconds * mps });
    const parts = [part('walk', 300, 1.4), part('run', 900, 3.4), part('walk', 120, 1.3), part('run', 600, 3.4),
      part('walk', 60, 0.1), part('run', 300, 3.4), part('walk', 400, 1.4)];
    expect(parts.map((_, i) => partTitle(i, parts)))
      .toEqual(['Warm-up walk', 'Run 1', 'Walking break', 'Run 2', 'Break', 'Run 3', 'Cool-down walk']);
    expect(partRows(parts, true)[4]!.figures).toBe('6 m · 1:00');
  });

  it('judges the fastest run by its longest stretch without a walk, and never a walk', () => {
    // Steady at 8:30; the walked mile alone would make r1 the slower run.
    const steady = run('steady', { run_parts: null, moving_time_sec: 1530, date: '2026-10-20' });
    const entries = history([steady, run('r1'), walk()]);
    const found = findHighlights(entries, [], new Map(), '2026-10-24');
    expect(found.fastestRun).toMatchObject({ entry: { id: 'r1' }, seconds: 960, meters: 3218.7 });
    expect(found.longestRun!.entry.id).not.toBe('walk');
    const badges = findRecords(entries, [], new Map(), () => true, () => '');
    expect(badges.get('activity:r1')).toContainEqual({ label: 'Fastest run yet', tier: 'all', metric: 'pace' });
    expect(badges.get('activity:walk')).toBeUndefined();
  });
});
