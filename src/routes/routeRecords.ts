import { Hono } from 'hono';
import type { HonoEnv } from '../types';
import { RouteRecordError } from '../services/routeRecords';
import { getRouteRecordEvidence, createRouteRecord, getRouteRecord, listRouteRecords, deleteRouteRecord,
  refreshRouteRecord, setRouteRecordGroup, setRouteRecordParticipation, getRouteRecordLeaderboard,
  setRouteRecordAttemptExcluded } from '../db';

export const routeRecordRoutes = new Hono<HonoEnv>();
routeRecordRoutes.use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next(); });
routeRecordRoutes.onError((error, c) => {
  if (error instanceof RouteRecordError) return c.json({ error: error.message, ...(error.attempt ? { attempt: error.attempt } : {}) }, error.status);
  throw error;
});
function bad(message: string): never { throw new RouteRecordError(400, message); }
async function body(c: { req: { json(): Promise<unknown> } }): Promise<Record<string, unknown>> {
  let value: unknown;
  try { value = await c.req.json(); } catch { return bad('Expected a JSON object'); }
  if (!value || Array.isArray(value) || typeof value !== 'object') return bad('Expected a JSON object');
  return value as Record<string, unknown>;
}
routeRecordRoutes.get('/activities/:id/route-record-evidence', async c =>
  c.json(await getRouteRecordEvidence(c.env.DB, c.env, c.get('userId'), c.req.param('id'))));
routeRecordRoutes.get('/route-records', async c => c.json(await listRouteRecords(c.env.DB, c.get('userId'), c.req.query('cursor'))));
routeRecordRoutes.post('/route-records', async c => {
  const b = await body(c);
  if (typeof b.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(b.id)) bad('id must be a UUID');
  if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 100) bad('Name must have 1 to 100 characters');
  if (typeof b.activity_id !== 'string' || b.activity_id.length > 500 || typeof b.evidence_hash !== 'string' || !/^[a-f0-9]{64}$/.test(b.evidence_hash)) bad('Activity evidence is required');
  if (b.kind !== 'section' && b.kind !== 'loop') bad('Choose a section or loop');
  if (!Number.isInteger(b.track_index) || Number(b.track_index) < 0 || typeof b.start_m !== 'number' || !Number.isFinite(b.start_m) || b.start_m < 0) bad('Invalid start position');
  if (b.end_m !== undefined && (typeof b.end_m !== 'number' || !Number.isFinite(b.end_m) || b.end_m < 0)) bad('Invalid finish position');
  if (b.reverse !== undefined && typeof b.reverse !== 'boolean') bad('Invalid direction');
  return c.json(await createRouteRecord(c.env.DB, c.env, c.get('userId'), {
    id: b.id as string, name: b.name as string, activity_id: b.activity_id as string, evidence_hash: b.evidence_hash as string,
    kind: b.kind as 'section' | 'loop', track_index: b.track_index as number, start_m: b.start_m as number,
    end_m: b.end_m as number | undefined, reverse: b.reverse as boolean | undefined,
  }, c.get('appClient')));
});
routeRecordRoutes.get('/route-records/:id', async c => c.json(await getRouteRecord(c.env.DB, c.get('userId'), c.req.param('id'))));
routeRecordRoutes.delete('/route-records/:id', async c => c.json(await deleteRouteRecord(c.env.DB, c.get('userId'), c.req.param('id'), c.get('appClient'))));
routeRecordRoutes.post('/route-records/:id/refresh', async c => {
  const b = await body(c);
  if (b.cursor !== undefined && (typeof b.cursor !== 'string' || b.cursor.length > 1500)) bad('Invalid history cursor');
  return c.json(await refreshRouteRecord(c.env.DB, c.env, c.get('userId'), c.req.param('id'), b.cursor as string | undefined, c.get('appClient')));
});
routeRecordRoutes.put('/route-records/:id/groups/:groupId', async c => {
  const b = await body(c);
  if (typeof b.shared !== 'boolean') bad('shared must be a boolean');
  return c.json(await setRouteRecordGroup(c.env.DB, c.get('userId'), c.req.param('id'), c.req.param('groupId'), b.shared as boolean, c.get('appClient')));
});
routeRecordRoutes.put('/route-records/:id/groups/:groupId/participation', async c => {
  const b = await body(c);
  if (typeof b.enabled !== 'boolean' || typeof b.include_history !== 'boolean') bad('enabled and include_history must be booleans');
  return c.json(await setRouteRecordParticipation(c.env.DB, c.get('userId'), c.req.param('id'), c.req.param('groupId'),
    b.enabled as boolean, b.include_history as boolean, c.get('appClient')));
});
routeRecordRoutes.get('/route-records/:id/leaderboard', async c => {
  const groupId = c.req.query('group_id');
  if (!groupId || groupId.length > 100) bad('group_id is required');
  return c.json(await getRouteRecordLeaderboard(c.env.DB, c.get('userId'), c.req.param('id'), groupId));
});
routeRecordRoutes.put('/route-records/:id/attempts/:attemptId', async c => {
  const b = await body(c);
  if (typeof b.excluded !== 'boolean' || typeof b.expected_evidence_hash !== 'string' || !/^[a-f0-9]{64}$/.test(b.expected_evidence_hash)) bad('Current evidence and exclusion are required');
  if (!Number.isSafeInteger(b.expected_exclusion_version) || Number(b.expected_exclusion_version) < 0 || Number(b.expected_exclusion_version) >= Number.MAX_SAFE_INTEGER) bad('A current exclusion version is required');
  return c.json(await setRouteRecordAttemptExcluded(c.env.DB, c.get('userId'), c.req.param('id'), c.req.param('attemptId'),
    b.excluded as boolean, b.expected_evidence_hash as string, b.expected_exclusion_version as number, c.get('appClient')));
});
