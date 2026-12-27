// One wire contract for the iPhone, web and coach. The client UUID names
// one immutable entry, including the member's choice about an external copy.
import { parseClock } from './enduranceActivity';
import { isSport } from './sports';
import { isEffort } from './trainingLoad';
import { SWIM_LIMITS } from './swimDetail';
import { isCivilDate } from './services/athleteThresholds';
import { invalidFields, type FieldRule } from './validation';

const DISTANCE_SPORTS = new Set([
  'run', 'ride', 'swim', 'walk', 'hike', 'row', 'elliptical', 'skating',
  'downhill_ski', 'cross_country_ski', 'snowboard', 'paddling', 'surfing', 'sailing',
]);
const ENDURANCE = new Set(['run', 'ride', 'swim', 'walk']);
const COARSE = new Set([...ENDURANCE, 'hike', 'row', 'elliptical', 'strength', 'yoga']);

export function manualKind(sport: string): string {
  if (sport === 'downhill_ski' || sport === 'cross_country_ski') return 'ski';
  return COARSE.has(sport) ? sport : 'other';
}

const integer = (min: number, max: number): FieldRule => v =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const text = (max: number): FieldRule => v => typeof v === 'string' && v.length <= max;
const nullable = (rule: FieldRule): FieldRule => v => v == null || rule(v);

const required = {
  id: (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v),
  date: isCivilDate,
  start_time: (v: unknown) => parseClock(v) !== null,
  duration_s: integer(1, 86400),
  sport: isSport,
};
const optional = {
  title: nullable(text(200)),
  notes: nullable(text(4000)),
  effort: nullable(isEffort),
  avg_hr: nullable(integer(20, 250)),
  calories: nullable(integer(0, 100_000)),
  indoor: nullable(v => typeof v === 'boolean'),
  distance_m: nullable(v => typeof v === 'number' && v > 0 && v <= 2_000_000),
  swim_location: nullable(v => v === 'pool' || v === 'open_water'),
  pool_length_m: nullable(v => typeof v === 'number' && v >= SWIM_LIMITS.poolLengthM.min && v <= SWIM_LIMITS.poolLengthM.max),
  pool_unit: nullable(v => v === 'yd' || v === 'm'),
  lengths: nullable(integer(1, SWIM_LIMITS.lengths)),
  copy_to_intervals: nullable(v => typeof v === 'boolean'),
  copy_generation: nullable(integer(0, Number.MAX_SAFE_INTEGER)),
};

export function parseManualActivity(b: Record<string, unknown>, requireCopyGeneration = true) {
  const fields = invalidFields(b, required, optional);
  fields.push(...Object.keys(b).filter(k => !Object.hasOwn(required, k) && !Object.hasOwn(optional, k)));
  const sport = b.sport as string;
  if (b.indoor && !['run', 'ride', 'walk'].includes(sport)) fields.push('indoor');
  if (b.copy_to_intervals && !ENDURANCE.has(sport)) fields.push('copy_to_intervals');
  if (b.copy_to_intervals ? requireCopyGeneration && b.copy_generation == null : b.copy_generation != null) {
    fields.push('copy_generation');
  }
  if (b.distance_m != null && !DISTANCE_SPORTS.has(sport)) fields.push('distance_m');
  if (b.swim_location != null && sport !== 'swim') fields.push('swim_location');
  if (b.pool_length_m != null || b.pool_unit != null || b.lengths != null) {
    if (b.swim_location !== 'pool') fields.push('swim_location');
    if (b.pool_length_m == null) fields.push('pool_length_m');
    if (b.pool_unit == null) fields.push('pool_unit');
  }
  const length = (b.pool_length_m ?? null) as number | null;
  const lengths = (b.lengths ?? null) as number | null;
  let distance = (b.distance_m ?? null) as number | null;
  // Use the same decimeter precision as distance and pace conversions in MCP.
  if (!fields.length && distance !== null) {
    distance = Math.round(distance * 10) / 10;
    if (distance === 0) fields.push('distance_m');
  }
  if (!fields.length && length !== null && lengths !== null) {
    const meters = Math.round(length * lengths * 10) / 10;
    if (distance !== null && Math.abs(meters - distance) > 0.1) fields.push('distance_m');
    distance = meters;
  }
  if (fields.length) return { error: 'invalid_fields' as const, fields: [...new Set(fields)] };

  const input = {
    id: (b.id as string).toLowerCase(), date: b.date as string, start_time: parseClock(b.start_time)!,
    sport, duration_s: b.duration_s as number, distance_m: distance,
    title: (b.title as string | undefined)?.trim() || null,
    notes: (b.notes as string | undefined)?.trim() || null,
    effort: (b.effort ?? null) as number | null,
    avg_hr: (b.avg_hr ?? null) as number | null,
    calories: (b.calories ?? null) as number | null,
    indoor: b.indoor === true,
    swim_location: (b.swim_location ?? null) as 'pool' | 'open_water' | null,
    pool_unit: (b.pool_unit ?? null) as 'yd' | 'm' | null,
    pool_length_m: length, lengths,
    copy_to_intervals: b.copy_to_intervals === true,
    copy_generation: (b.copy_generation ?? null) as number | null,
  };
  return { input };
}
