import type { EncodedRoute } from '../../src/activityRoute';
import type { RouteCourseSelection } from '../../src/routeRecords';
import { request } from './api';

export interface RouteEvidence {
  activity_id: string;
  sport: 'run' | 'ride';
  source: string;
  route: EncodedRoute;
  evidence_hash: string;
  timing: 'recorded' | 'unavailable';
}
export interface RouteAttempt {
  id: string;
  activity_id: string;
  date: string;
  start_ms: number;
  end_ms: number;
  elapsed_ms: number;
  excluded: boolean;
  evidence_hash: string;
}
export interface SavedRoute {
  id: string;
  name: string;
  owner_id: string;
  sport: 'run' | 'ride';
  kind: 'section' | 'loop';
  points: { lat: number; lon: number }[];
  distance_m: number;
  created_at: number;
  is_owner: boolean;
  best?: RouteAttempt | null;
  checked_at?: number | null;
}
export interface RoutePublication {
  group_id: string;
  group_name: string;
  participation: { enabled: boolean; include_history: boolean } | null;
}
export interface RouteRecordDetail {
  course: SavedRoute;
  attempts: RouteAttempt[];
  attempts_truncated: boolean;
  best: RouteAttempt | null;
  checked_at: number | null;
  coverage: 'available_history';
  publications: RoutePublication[];
}
export interface RouteRefreshPage {
  processed: number;
  matched: number;
  unavailable: number;
  ineligible: number;
  next_cursor: string | null;
  complete: boolean;
  checked_at: number | null;
}
export interface RouteLeaderboard {
  entries: { rank: number; user_id: string; display_name: string | null; elapsed_ms: number; date: string }[];
  checked_at: number | null;
  coverage: 'available_history';
}
export type CreateRouteRecord = RouteCourseSelection & {
  id: string; name: string; activity_id: string; evidence_hash: string;
};
const coursePath = (id: string) => `/api/route-records/${encodeURIComponent(id)}`;
const groupPath = (id: string, groupId: string) => `${coursePath(id)}/groups/${encodeURIComponent(groupId)}`;
export const fetchRouteEvidence = (activityId: string, accountId: string) =>
  request<RouteEvidence>('GET', `/api/activities/${encodeURIComponent(activityId)}/route-record-evidence`, undefined, accountId);
export const fetchRouteRecords = (accountId: string, cursor?: string) => request<{ courses: SavedRoute[]; next_cursor: string | null }>('GET', `/api/route-records${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, undefined, accountId);
export const fetchRouteRecord = (id: string, accountId: string) => request<RouteRecordDetail>('GET', coursePath(id), undefined, accountId);
export async function createRouteRecord(body: CreateRouteRecord, accountId: string): Promise<SavedRoute> {
  const receipt = await request<{ course: SavedRoute }>('POST', '/api/route-records', body, accountId);
  if (!receipt?.course || receipt.course.id !== body.id || receipt.course.owner_id !== accountId
      || receipt.course.name !== body.name || receipt.course.kind !== body.kind) throw new Error('unreadable_route_receipt');
  return receipt.course;
}
export const refreshRouteRecords = (id: string, cursor: string | null, accountId: string) =>
  request<RouteRefreshPage>('POST', `${coursePath(id)}/refresh`, cursor ? { cursor } : {}, accountId);
export const deleteRouteRecord = (id: string, accountId: string) => request('DELETE', coursePath(id), undefined, accountId);
export const fetchRouteGroups = (accountId: string) => request<{ groups: { id: string; name: string }[] }>('GET', '/api/groups', undefined, accountId);
export const publishRouteRecord = (id: string, groupId: string, shared: boolean, accountId: string) =>
  request('PUT', groupPath(id, groupId), { shared }, accountId);
export const participateInRoute = (id: string, groupId: string, enabled: boolean, includeHistory: boolean, accountId: string) =>
  request('PUT', `${groupPath(id, groupId)}/participation`, { enabled, include_history: includeHistory }, accountId);
export const fetchRouteLeaderboard = (id: string, groupId: string, accountId: string) =>
  request<RouteLeaderboard>('GET', `${coursePath(id)}/leaderboard?group_id=${encodeURIComponent(groupId)}`, undefined, accountId);
export const excludeRouteAttempt = (id: string, attempt: RouteAttempt, excluded: boolean, accountId: string) =>
  request('PUT', `${coursePath(id)}/attempts/${encodeURIComponent(attempt.id)}`, { excluded, expected_evidence_hash: attempt.evidence_hash }, accountId);
