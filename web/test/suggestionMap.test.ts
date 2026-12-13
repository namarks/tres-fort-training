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

  it('draws continuous dashed trails under the course, credits visible sources and links Metro terms', () => {
    const html = preview([
      { ...road('River St', point(0, -0.002), point(0.01, -0.002)), source: 'U.S. Census Bureau' },
      { ...road('Creek Trail', point(0, 0.002), point(0.005, 0.002), point(0.01, 0.002)), source: 'Metro' },
      { ...road('Creek Trail', point(0.01, 0.002), point(0.02, 0.002)), source: 'Metro' },
      { ...road('Far Trail', point(0, 1), point(1, 1)), source: 'USGS' },
      road('Far Road', point(0, -1), point(1, -1)),
    ]);
    expect(html).toContain('Street and trail map of Park run');
    expect(html).toContain('Streets · U.S. Census Bureau');
    expect(html).toContain('Trails · <a href="/map-credits.html" target="_blank" rel="noopener noreferrer"');
    expect(html).toMatch(/aria-label="Metro trail data credits .*">Metro<\/a>/);
    expect(html.match(/>Metro<\/a>/g)).toHaveLength(1);
    expect(html).not.toMatch(/USGS|DataSF|Far Trail|Far Road/);
    expect(html).toContain('M32.0,50.8L180.0,50.8L328.0,50.8');
    expect(html).toMatch(/class="suggestion-trail"[^>]*stroke-dasharray="5 5".*course-selection.*↑.*>S<.*>F</);
    expect(html.match(/>Creek Trail<\/text>/g)).toHaveLength(1);
    expect(html).toContain('>River St</text>');
  });

  it('keeps trail-only previews distinct and offsets labels from the course', () => {
    const html = preview([{ ...road('Bay Trail', ...section.points), source: 'USGS' }]);
    expect(html).toContain('Trail map of Park run');
    expect(html).toContain('Trails · USGS');
    expect(html).toContain('class="suggestion-trail-name" transform="translate(106,94) rotate(0)"');
    expect(html).not.toMatch(/Streets|DataSF|Census|Metro|href=|Route outline/);
    const long = preview([{ ...road('Scenic Creek Trail', ...section.points), source: 'Metro' }]);
    expect(long).toContain('translate(180,78) rotate(0)');
    expect(long).toContain('>Scenic Creek Trail</text>');
  });

  it('prioritizes the trail label when a parallel street name would collide', () => {
    const html = preview([
      road('Lake St', point(0.004, 0.002), point(0.006, 0.002)),
      { ...road('Rim Trail', point(0.004, 0.002), point(0.006, 0.002)), source: 'USGS' },
    ]);
    expect(html).toContain('>Rim Trail</text>');
    expect(html).not.toContain('>Lake St</text>');
    expect(html).toContain('Streets · DataSF');
    expect(html).toContain('Trails · USGS');
  });
});
