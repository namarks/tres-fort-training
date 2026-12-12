import type { RouteRefreshPage } from './routeRecordsApi';

/** One explicit check is bounded. A cancelled view never starts another page. */
export async function scanRouteActivities(options: {
  cursor: string | null;
  read: (cursor: string | null) => Promise<RouteRefreshPage>;
  cancelled: () => boolean;
  progress: (page: RouteRefreshPage) => void;
  maxPages?: number;
}): Promise<{ cursor: string | null; reason: 'complete' | 'cancelled' | 'unavailable' | 'limit' | 'stalled' }> {
  let cursor = options.cursor;
  const seen = new Set<string>();
  if (cursor) seen.add(cursor);
  for (let i = 0; i < (options.maxPages ?? 20); i++) {
    if (options.cancelled()) return { cursor, reason: 'cancelled' };
    const page = await options.read(cursor);
    if (options.cancelled()) return { cursor, reason: 'cancelled' };
    options.progress(page);
    if (page.complete) return { cursor: null, reason: page.unavailable > 0 ? 'unavailable' : 'complete' };
    if (!page.next_cursor || seen.has(page.next_cursor)) return { cursor, reason: 'stalled' };
    cursor = page.next_cursor;
    seen.add(cursor);
    if (page.unavailable > 0) return { cursor, reason: 'unavailable' };
  }
  return { cursor, reason: 'limit' };
}
