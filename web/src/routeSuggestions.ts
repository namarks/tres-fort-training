import { asEncodedRoute, MAX_ROUTE_POINTS } from '../../src/activityRoute';
import { ApiError, SignedOutError } from './api';
import type { RouteSuggestion } from './detectRouteSuggestions';
import { fetchRouteEvidence, type RouteEvidence, type SavedRoute } from './routeRecordsApi';

export type { RouteSuggestion };
export const RECENT_ACTIVITY_LIMIT = 60;
type Activity = { id: string; kind: string; source: string; date: string; deleted_at?: number | null; duplicate_of?: string | null };

function analyze(evidence: RouteEvidence[], saved: readonly SavedRoute[], signal: AbortSignal) {
  return new Promise<RouteSuggestion[]>((resolve, reject) => {
    const worker = new Worker(new URL('./routeSuggestions.worker.ts', import.meta.url), { type: 'module' });
    function stop() {
      worker.terminate();
      signal.removeEventListener('abort', cancel);
    }
    function cancel() { stop(); reject(signal.reason); }
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = (event: MessageEvent<RouteSuggestion[]>) => { stop(); resolve(event.data); };
    worker.onerror = worker.onmessageerror = () => { stop(); reject(new Error('route_analysis_failed')); };
    try { worker.postMessage({ evidence, saved }); }
    catch (reason) { stop(); reject(reason); }
  });
}

// Only an explicit search reads GPS. Keep at most two reads in flight, and
// bound the total input before copying it into a short-lived worker.
export async function findRouteSuggestions(activities: readonly Activity[], saved: readonly SavedRoute[],
  accountId: string, signal: AbortSignal, progress: (checked: number, total: number) => void) {
  const eligible = new Map(activities.filter(a => !a.deleted_at && !a.duplicate_of
    && ['run', 'ride'].includes(a.kind) && ['recording', 'intervals', 'healthkit', 'health_connect', 'fit'].includes(a.source))
    .map(a => [a.id, a]));
  const recent = [...eligible.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, RECENT_ACTIVITY_LIMIT);
  const evidence: RouteEvidence[] = [];
  let checked = 0, points = 0, halted = false;
  progress(checked, recent.length);
  for (let i = 0; i < recent.length && !halted; i += 2) {
    signal.throwIfAborted();
    const batch = recent.slice(i, i + 2);
    const responses = await Promise.allSettled(batch.map(a => fetchRouteEvidence(a.id, accountId, signal)));
    signal.throwIfAborted();
    for (const [offset, result] of responses.entries()) {
      checked++;
      if (result.status === 'rejected') {
        if (result.reason instanceof SignedOutError) throw result.reason;
        if (!(result.reason instanceof ApiError) || result.reason.status !== 404) halted = true;
        continue;
      }
      const e = result.value;
      if (!e || e.activity_id !== batch[offset]!.id || e.sport !== batch[offset]!.kind || !e.evidence_hash
        || !['recording', 'intervals', 'healthkit', 'health_connect'].includes(e.source) || e.timing !== 'recorded'
        || !asEncodedRoute(e.route) || e.route.dt.length < 2 || e.route.dt.length > MAX_ROUTE_POINTS) continue;
      if (points + e.route.dt.length > 400_000) { halted = true; continue; }
      points += e.route.dt.length;
      evidence.push(e);
    }
    progress(checked, halted ? checked : recent.length);
  }
  signal.throwIfAborted();
  if (halted && !evidence.length) throw new Error('route_history_unavailable');
  const suggestions = evidence.length >= 3 ? await analyze(evidence, saved, signal) : [];
  signal.throwIfAborted();
  return { suggestions, checked, usable: evidence.length, unavailable: checked - evidence.length, limited: halted || checked < eligible.size };
}
