import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RouteCourseGeometry } from '../../src/routeRecords';
import { SuggestionMap } from '../src/SuggestionMap';
import type { Street } from '../src/segmentStreets';

const point = (lon: number, lat = 0) => ({ lon, lat });
const section: RouteCourseGeometry = { kind: 'section', distance_m: 1112, points: [point(0), point(0.01)] };
const road = (name: string, ...points: Street['points']): Street => ({ name, area: 'Example', points });
function preview(streets: Street[], course = section) {
  return renderToStaticMarkup(createElement(SuggestionMap, { streets, course, label: 'Park run' }));
}

describe('local suggestion maps', () => {
  it('clips through streets to the card, labels repeated blocks once and skips overlapping names', () => {
    const html = preview([
      road('Lake St', point(-1, 0.002), point(1, 0.002)),
      road('Lake St', point(0.004, 0.002), point(0.008, 0.002)),
      road('Duplicate', point(0.004, 0.002), point(0.006, 0.002)),
      road('Bay Ave', point(0.008, -0.002), point(0, -0.002)),
      road('Outside', point(-1, 1), point(1, 1)),
    ]);
    expect(html).toContain('Street map of Park run');
    expect(html).toContain('Streets · DataSF');
    expect(html).toContain('M0.0,50.8L360.0,50.8');
    expect(html.match(/>Lake St<\/text>/g)).toHaveLength(1);
    expect(html).toContain('>Bay Ave</text>');
    expect(html).not.toMatch(/Duplicate|Outside|<image|href=|https?:/);
    expect(html).toContain('M32.00,110.00 L328.00,110.00');
    expect(html).toMatch(/rotate\(90\).*↑/);
    expect(html).toContain('>S</text>');
    expect(html).toContain('>F</text>');
  });

  it('uses one start and finish gate on loops and keeps the arrow in the outline', () => {
    const loop: RouteCourseGeometry = {
      kind: 'loop', distance_m: 4448, points: [point(0), point(0.01), point(0.01, 0.01), point(0, 0.01), point(0)],
    };
    const html = preview([], loop);
    expect(html).toContain('Route outline of Park run');
    expect(html).toContain('>S/F</text>');
    expect(html).toContain('>↑</text>');
    expect(html).not.toMatch(/>F<|DataSF|suggestion-street|NaN/);
  });

  it('widens a tight frame when a nearby street name would otherwise be lost', () => {
    const html = preview([road('North St', point(0, 0.00375), point(0.01, 0.00375))]);
    expect(html).toContain('>North St</text>');
    expect(html).toContain('M52.00,110.00 L308.00,110.00');
  });

  it('puts the street name beside a coincident course without hiding the route or gates', () => {
    const html = preview([road('Park St', ...section.points)]);
    expect(html).toContain('translate(106,94) rotate(0)');
    expect(html).toContain('>Park St</text>');
  });

  it('does not claim street coverage when every line is outside the viewport', () => {
    const html = preview([road('Off map', point(-1, 0), point(-1, 1)), road('Single point', point(0), point(0))]);
    expect(html).toContain('Route outline');
    expect(html).toContain('course-selection');
    expect(html).toContain('M32.00,110.00 L328.00,110.00');
    expect(html).not.toMatch(/DataSF|Off map|Single point/);
  });
});
