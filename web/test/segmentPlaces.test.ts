import { describe, expect, it } from 'vitest';
import { segmentLabel } from '../src/segmentPlaces';

describe('suggested map labels', () => {
  const park = { road: 'JFK Promenade', area: 'Golden Gate Park', city: 'San Francisco' };

  it('prefers a consistent street and gives the surrounding area', () => {
    expect(segmentLabel([park, {}, { ...park, road: ' JFK PROMENADE ' }], false))
      .toEqual({ title: 'JFK Promenade', context: 'Golden Gate Park' });
  });

  it('uses the park for loops and sections that change roads', () => {
    expect(segmentLabel([park, park, park], true)).toEqual({ title: 'Golden Gate Park loop', context: 'San Francisco' });
    expect(segmentLabel([park, { ...park, road: 'Middle Drive' }, park], false)?.title).toBe('Golden Gate Park');
  });

  it('keeps travel order when crossing neighborhoods and avoids inventing a loop name', () => {
    const points = [{ area: 'Marina' }, { area: 'Marina' }, {}, {}, { area: 'Presidio' }, { area: 'Presidio' }];
    expect(segmentLabel(points, false)?.title).toBe('Marina to Presidio');
    expect(segmentLabel(points.reverse(), false)?.title).toBe('Presidio to Marina');
    expect(segmentLabel(points, true)).toBeUndefined();
  });

  it('does not turn one isolated match or city-level results into a title', () => {
    expect(segmentLabel([park, {}, {}], false)).toBeUndefined();
    expect(segmentLabel(Array(3).fill({ city: 'San Francisco' }), false)).toBeUndefined();
    expect(segmentLabel([{}, {}, {}], true)).toBeUndefined();
  });
});
