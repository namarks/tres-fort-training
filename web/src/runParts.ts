// A partly walked run on the web (docs/plans/run-detail-charts P9), as the
// iPhone app shows it (RunParts.swift): the pace of what was run leads, each
// part is listed, and the whole workout stays beside it. The Worker finds the
// parts (src/runParts.ts); this only words them. Pure: ActivityPage.tsx draws.
import type { RunPart } from '../../src/runParts';
import { lapClock } from './runLaps';

export type { RunPart };

export interface Effort {
  seconds: number;
  meters: number;
}

export interface RunPaces {
  parts: RunPart[];
  /** Everything that was run; null when it was walked throughout. */
  running: Effort | null;
  /** The longest stretch run without a walk, which a fastest pace can fairly
   * be judged by. */
  longestRun: Effort | null;
}

export interface PartRow {
  kind: RunPart['kind'];
  title: string;
  figures: string;
  /** Share of the moving time, 0 to 1. */
  width: number;
  /** Speed against the fastest part, 0.12 to 1. */
  height: number;
}

const MILE = 1609.344;
/** Slower than this, in meters a second, nobody was walking anywhere. */
const STANDING_MPS = 0.4;

function parse(json: string | null | undefined): RunPart[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return [];
    const parts = value as RunPart[];
    return parts.every((p) => (p?.kind === 'run' || p?.kind === 'walk')
      && Number.isFinite(p.moving_s) && Number.isFinite(p.distance_m)) ? parts : [];
  } catch {
    return [];
  }
}

/** Null for anything but a run with walking in it, and for a run the member
 * said leads with its whole pace. */
export function runPaces(activity: {
  kind: string; run_parts?: string | null; pace_basis?: string | null;
}): RunPaces | null {
  if (activity.kind !== 'run' || activity.pace_basis === 'whole') return null;
  const parts = parse(activity.run_parts);
  if (!parts.some((p) => p.kind === 'walk')) return null;
  const run = parts.filter((p) => p.kind === 'run');
  const effort = (all: RunPart[]): Effort => ({
    seconds: all.reduce((s, p) => s + p.moving_s, 0), meters: all.reduce((m, p) => m + p.distance_m, 0),
  });
  const longest = run.reduce<RunPart | null>((a, b) => (a && a.distance_m >= b.distance_m ? a : b), null);
  return { parts, running: run.length ? effort(run) : null, longestRun: longest && effort([longest]) };
}

/** Recorded as a run and walked throughout: shown as the walk it was. */
export const isWalkedRun = (paces: RunPaces | null): boolean => paces !== null && paces.running === null;

/** "7:20 /mi", or null for almost no distance. */
export function effortPace({ seconds, meters }: Effort, miles: boolean): string | null {
  if (seconds <= 0 || meters < 10) return null;
  const pace = seconds / (meters / (miles ? MILE : 1000));
  return pace < 3600 ? `${lapClock(Math.round(pace))} /${miles ? 'mi' : 'km'}` : null;
}

/** "3.50 mi", or meters under a kilometer. */
export function effortDistance(meters: number, miles: boolean): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / (miles ? MILE : 1000)).toFixed(2)} ${miles ? 'mi' : 'km'}`;
}

/** "4.50 mi · 43:40 · 9:42 /mi" */
export function effortText(effort: Effort, miles: boolean): string {
  return [effortDistance(effort.meters, miles), lapClock(effort.seconds), effortPace(effort, miles)]
    .filter(Boolean).join(' · ');
}

/** A part's name by where it sits: nothing here needs a plan. */
export function partTitle(index: number, parts: readonly RunPart[]): string {
  const part = parts[index]!;
  if (part.kind === 'run') {
    const runs = parts.filter((p) => p.kind === 'run');
    return runs.length > 1 ? `Run ${runs.indexOf(part) + 1}` : 'Run';
  }
  if (parts.length === 1) return 'Walk';
  if (part.moving_s > 0 && part.distance_m / part.moving_s < STANDING_MPS) return 'Break';
  if (index === 0) return 'Warm-up walk';
  return index === parts.length - 1 ? 'Cool-down walk' : 'Walking break';
}

export function partRows(parts: readonly RunPart[], miles: boolean): PartRow[] {
  const speed = (p: RunPart) => (p.moving_s > 0 ? p.distance_m / p.moving_s : 0);
  const fastest = Math.max(...parts.map(speed), 0.001);
  const total = Math.max(1, parts.reduce((s, p) => s + p.moving_s, 0));
  return parts.map((part, i) => {
    const title = partTitle(i, parts);
    const effort = { seconds: part.moving_s, meters: part.distance_m };
    return {
      kind: part.kind,
      title,
      figures: title === 'Break'
        ? `${effortDistance(part.distance_m, miles)} · ${lapClock(part.moving_s)}` : effortText(effort, miles),
      width: part.moving_s / total,
      height: Math.max(0.12, speed(part) / fastest),
    };
  });
}
