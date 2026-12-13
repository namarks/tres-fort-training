// Each sample describes the public streets near one point along the course.
export interface SegmentPlace {
  road?: string;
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

/** Favor a consistent street on a section and an area on a circuit.
 * A city on its own is rarely enough to identify a particular segment. */
export function segmentLabel(samples: SegmentPlace[], loop: boolean): SegmentLabel | undefined {
  const area = agreement(samples.map(p => p.area));
  const road = agreement(samples.map(p => p.road));
  const city = agreement(samples.map(p => p.city));
  const ends = Math.ceil(samples.length / 3);
  const start = agreement(samples.slice(0, ends).map(p => p.area));
  const end = agreement(samples.slice(-ends).map(p => p.area));
  const crossing = start && end && start.toLowerCase() !== end.toLowerCase() ? `${start} to ${end}` : undefined;
  if (!loop && road) return { title: road, context: area ?? crossing ?? city };
  if (area) return { title: loop ? `${area} loop` : area, context: city };
  if (!loop && crossing) return { title: crossing, context: city };
  if (loop && road) return { title: /\bloop$/i.test(road) ? road : `${road} loop`, context: city };
}
