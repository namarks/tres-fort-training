// Each sample describes the public streets near one point along the course.
export interface SegmentPlace {
  road?: string;
  trail?: string;
  county?: string;
  area?: string;
  city?: string;
}

export interface SegmentLabel {
  title: string;
  context?: string;
}

function agreement(values: (string | undefined)[]) {
  const names = values.map(value => value?.trim()).filter((name): name is string => !!name);
  if (names.length < Math.max(2, Math.ceil(values.length * 2 / 3))) return;
  const first = names[0]!;
  return names.every(name => name.toLowerCase() === first.toLowerCase()) ? first : undefined;
}

function crossing(values: (string | undefined)[]) {
  const ends = Math.ceil(values.length / 3);
  const start = agreement(values.slice(0, ends));
  const end = agreement(values.slice(-ends));
  return start && end && start.toLowerCase() !== end.toLowerCase() ? `${start} to ${end}` : undefined;
}

export function locality(samples: SegmentPlace[]) {
  const cities = samples.map(p => p.city);
  return agreement(cities) ?? crossing(cities) ?? agreement(samples.map(p => p.county));
}

export function agreedTrail(samples: SegmentPlace[]) {
  return agreement(samples.map(p => p.trail));
}

function loopTitle(name: string) {
  return /\bloop$/i.test(name) ? name : `${name} loop`;
}

/** Use a named trail when the course follows it, otherwise prefer a consistent
 * street on a section and a neighborhood on a circuit. A city alone is context. */
export function segmentLabel(samples: SegmentPlace[], loop: boolean): SegmentLabel | undefined {
  const areas = samples.map(p => p.area);
  const area = agreement(areas);
  const roads = samples.map(p => p.road);
  const road = agreement(roads);
  const city = locality(samples);
  const context = area ?? crossing(areas) ?? city;
  const trail = agreedTrail(samples);
  if (trail) return { title: loop ? loopTitle(trail) : trail, context };
  if (!loop && road) return { title: road, context };
  if (area) return { title: loop ? loopTitle(area) : area, context: city };
  if (loop) return road ? { title: loopTitle(road), context: city } : undefined;
  const ends = crossing(areas) ?? crossing(roads);
  if (ends && ends.length <= 75) return { title: ends, context: city };
}
