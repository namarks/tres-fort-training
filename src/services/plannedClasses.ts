// Studio classes on the plan (classes-on-the-plan P0, migration 0083). The
// iPhone reads its own calendar, matches the classes, and sends only those
// for a window of dates; this service keeps them, removes the ones the
// calendar no longer has, and records the member's own changes. Exposed
// through db.ts; routes stay thin.
import { isSport } from '../sports';
import type { AppClient } from '../types';

export interface PlannedClassRow {
  id: string;
  user_id: string;
  source: 'calendar' | 'manual';
  source_key: string | null;
  date: string;
  start_time: string;
  duration_min: number;
  sport: string;
  title: string;
  studio: string | null;
  attendance: 'went' | 'missed' | null;
  dismissed: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface CalendarClassInput {
  source_key: string;
  date: string;
  start_time: string;
  duration_min: number;
  sport: string;
  title: string;
  studio: string | null;
}

export interface CalendarClassSync {
  /** The sending install's id: a sync removes only classes it sent. */
  device: string;
  from: string;
  to: string;
  classes: CalendarClassInput[];
}

export const PLANNED_CLASS_LIMITS = {
  /** Widest window one sync may reconcile, in days (inclusive). */
  windowDays: 120,
  /** Most classes one sync may carry. */
  classes: 300,
  title: 120,
  studio: 120,
} as const;

export class PlannedClassError extends Error {
  constructor(public status: 400 | 404, message: string) { super(message); }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const KEY_RE = /^[a-f0-9]{64}$/;
const DEVICE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A real civil date in YYYY-MM-DD form. */
export function isCivilDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Days since 1970-01-01 for a civil date. */
export const dayNumber = (date: string) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d) / 86_400_000;
};

function text(value: unknown, max: number, field: string, optional: boolean): string | null {
  if (optional && (value === undefined || value === null)) return null;
  if (typeof value !== 'string') throw new PlannedClassError(400, `${field} must be text`);
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (!trimmed) {
    if (optional) return null;
    throw new PlannedClassError(400, `${field} is required`);
  }
  return [...trimmed].slice(0, max).join('');
}

/** Validates a sync body. Throws PlannedClassError(400) on the first problem. */
export function parseCalendarClassSync(body: unknown): CalendarClassSync {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PlannedClassError(400, 'Expected a JSON object');
  const b = body as Record<string, unknown>;
  if (typeof b.device !== 'string' || !DEVICE_RE.test(b.device.toLowerCase())) {
    throw new PlannedClassError(400, 'device must be the sending install\'s UUID');
  }
  if (!isCivilDate(b.from) || !isCivilDate(b.to)) throw new PlannedClassError(400, 'from and to must be dates');
  const span = dayNumber(b.to) - dayNumber(b.from) + 1;
  if (span < 1 || span > PLANNED_CLASS_LIMITS.windowDays) {
    throw new PlannedClassError(400, `The window must cover 1 to ${PLANNED_CLASS_LIMITS.windowDays} days`);
  }
  if (!Array.isArray(b.classes)) throw new PlannedClassError(400, 'classes must be a list');
  if (b.classes.length > PLANNED_CLASS_LIMITS.classes) {
    throw new PlannedClassError(400, `At most ${PLANNED_CLASS_LIMITS.classes} classes per sync`);
  }
  const seen = new Set<string>();
  const classes = b.classes.map((raw, i): CalendarClassInput => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new PlannedClassError(400, `Class ${i} must be an object`);
    const c = raw as Record<string, unknown>;
    if (typeof c.source_key !== 'string' || !KEY_RE.test(c.source_key)) throw new PlannedClassError(400, `Class ${i} needs a source_key digest`);
    if (seen.has(c.source_key)) throw new PlannedClassError(400, `Class ${i} repeats a source_key`);
    seen.add(c.source_key);
    if (!isCivilDate(c.date) || c.date < (b.from as string) || c.date > (b.to as string)) {
      throw new PlannedClassError(400, `Class ${i} must fall inside the window`);
    }
    if (typeof c.start_time !== 'string' || !TIME_RE.test(c.start_time)) throw new PlannedClassError(400, `Class ${i} needs a start_time HH:MM`);
    if (!Number.isInteger(c.duration_min) || (c.duration_min as number) < 5 || (c.duration_min as number) > 600) {
      throw new PlannedClassError(400, `Class ${i} needs a length of 5 to 600 minutes`);
    }
    if (!isSport(c.sport)) throw new PlannedClassError(400, `Class ${i} has an unknown sport`);
    return {
      source_key: c.source_key,
      date: c.date,
      start_time: c.start_time,
      duration_min: c.duration_min as number,
      sport: c.sport,
      title: text(c.title, PLANNED_CLASS_LIMITS.title, `Class ${i} title`, false)!,
      studio: text(c.studio, PLANNED_CLASS_LIMITS.studio, `Class ${i} studio`, true),
    };
  });
  return { device: b.device.toLowerCase(), from: b.from, to: b.to, classes };
}

const LIVE = `EXISTS (SELECT 1 FROM users WHERE id=?1)
  AND NOT EXISTS (SELECT 1 FROM account_deletion_receipts WHERE user_id=?1)`;

function audit(db: D1Database, userId: string, actor: AppClient, tool: string, args: Record<string, unknown>, at: number) {
  return db.prepare(`INSERT INTO audit_log (id,user_id,actor,tool,args,result,created_at)
    SELECT ?1,?2,?3,?4,?5,'{}',?6 WHERE changes()>0`)
    .bind(crypto.randomUUID(), userId, actor, tool, JSON.stringify(args), at);
}

/**
 * Reconciles one calendar window from one install in a single batch: every
 * listed class is added or brought up to date (a dismissed one stays
 * removed) and counted as listed by this install; this install stops
 * listing the window's calendar classes its list no longer has; and a class
 * no install lists any more is removed, unless the member already marked it
 * went or missed. So another phone's classes stay, even one both phones
 * chose. A class that keeps its date and time keeps its attendance. Rows
 * that didn't change keep their updated_at, so a repeated sync sends
 * nothing new to other devices. The sync itself is automatic, so it writes
 * no audit row.
 */
export async function syncCalendarClasses(
  db: D1Database,
  userId: string,
  input: CalendarClassSync,
): Promise<PlannedClassRow[]> {
  const at = Date.now();
  const payload = JSON.stringify(input.classes.map((c) => ({ ...c, id: crypto.randomUUID() })));
  const unlisted = `user_id=?1 AND source='calendar' AND date BETWEEN ?2 AND ?3
        AND source_key NOT IN (SELECT json_extract(value,'$.source_key') FROM json_each(?4))`;
  await db.batch([
    db.prepare(`INSERT INTO planned_classes
        (id,user_id,source,source_key,date,start_time,duration_min,sport,title,studio,
         attendance,dismissed,created_at,updated_at,deleted_at)
      SELECT json_extract(j.value,'$.id'),?1,'calendar',json_extract(j.value,'$.source_key'),
        json_extract(j.value,'$.date'),json_extract(j.value,'$.start_time'),
        json_extract(j.value,'$.duration_min'),json_extract(j.value,'$.sport'),
        json_extract(j.value,'$.title'),json_extract(j.value,'$.studio'),
        NULL,0,?3,?3,NULL
      FROM json_each(?2) j WHERE ${LIVE}
      ON CONFLICT(user_id,source_key) DO UPDATE SET
        attendance = CASE WHEN planned_classes.date=excluded.date AND planned_classes.start_time=excluded.start_time
          THEN planned_classes.attendance ELSE NULL END,
        date=excluded.date, start_time=excluded.start_time, duration_min=excluded.duration_min,
        sport=excluded.sport, title=excluded.title, studio=excluded.studio,
        deleted_at = CASE WHEN planned_classes.dismissed=1 THEN planned_classes.deleted_at ELSE NULL END,
        updated_at = MAX(planned_classes.updated_at+1, excluded.updated_at)
      WHERE planned_classes.date IS NOT excluded.date OR planned_classes.start_time IS NOT excluded.start_time
        OR planned_classes.duration_min IS NOT excluded.duration_min OR planned_classes.sport IS NOT excluded.sport
        OR planned_classes.title IS NOT excluded.title OR planned_classes.studio IS NOT excluded.studio
        OR (planned_classes.deleted_at IS NOT NULL AND planned_classes.dismissed=0)`)
      .bind(userId, payload, at),
    db.prepare(`INSERT OR IGNORE INTO planned_class_producers (class_id, origin)
      SELECT p.id, ?3 FROM planned_classes p
      JOIN json_each(?2) j ON p.source_key = json_extract(j.value,'$.source_key')
      WHERE p.user_id=?1`)
      .bind(userId, payload, input.device),
    db.prepare(`DELETE FROM planned_class_producers WHERE origin=?5
      AND class_id IN (SELECT id FROM planned_classes WHERE ${unlisted})`)
      .bind(userId, input.from, input.to, payload, input.device),
    db.prepare(`UPDATE planned_classes SET deleted_at=?5, updated_at=MAX(updated_at+1, ?5)
      WHERE ${unlisted} AND deleted_at IS NULL AND attendance IS NULL
        AND NOT EXISTS (SELECT 1 FROM planned_class_producers k WHERE k.class_id = planned_classes.id)`)
      .bind(userId, input.from, input.to, payload, at),
  ]);
  return listPlannedClasses(db, userId, input.from, input.to);
}

/** The member's classes on dates from..to, removed ones left out. */
export async function listPlannedClasses(
  db: D1Database,
  userId: string,
  from: string,
  to: string,
): Promise<PlannedClassRow[]> {
  const rows = await db.prepare(`SELECT * FROM planned_classes
      WHERE user_id=?1 AND deleted_at IS NULL AND date BETWEEN ?2 AND ?3
      ORDER BY date,start_time,id`)
    .bind(userId, from, to).all<PlannedClassRow>();
  return rows.results;
}

/**
 * Delta read for /api/state, same contract as the activity log: a full
 * reload (since 0) returns the current classes, an incremental pull every
 * row touched since the cursor, removed ones as tombstones.
 */
export async function plannedClassesForState(
  db: D1Database,
  userId: string,
  since: number,
): Promise<PlannedClassRow[]> {
  const rows = since > 0
    ? await db.prepare('SELECT * FROM planned_classes WHERE user_id=?1 AND updated_at > ?2 ORDER BY updated_at,id')
      .bind(userId, since).all<PlannedClassRow>()
    : await db.prepare('SELECT * FROM planned_classes WHERE user_id=?1 AND deleted_at IS NULL ORDER BY date,start_time,id')
      .bind(userId).all<PlannedClassRow>();
  return rows.results;
}

async function current(db: D1Database, userId: string, id: string): Promise<PlannedClassRow> {
  const row = await db.prepare('SELECT * FROM planned_classes WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL')
    .bind(id, userId).first<PlannedClassRow>();
  if (!row) throw new PlannedClassError(404, 'Class not found');
  return row;
}

/** Records "went", "missed", or clears it (null). Idempotent. */
export async function setPlannedClassAttendance(
  db: D1Database,
  userId: string,
  id: string,
  attendance: 'went' | 'missed' | null,
  actor: AppClient,
): Promise<PlannedClassRow> {
  const at = Date.now();
  await db.batch([
    db.prepare(`UPDATE planned_classes SET attendance=?3, updated_at=MAX(updated_at+1, ?4)
      WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL AND attendance IS NOT ?3`)
      .bind(id, userId, attendance, at),
    audit(db, userId, actor, 'set_class_attendance', { class_id: id, attendance }, at),
  ]);
  return current(db, userId, id);
}

/**
 * Removes one class. A calendar class stays removed through later syncs
 * (dismissed), so the member's choice wins over the calendar. Removing an
 * already removed class is a 404, like the activity log.
 */
export async function removePlannedClass(
  db: D1Database,
  userId: string,
  id: string,
  actor: AppClient,
): Promise<void> {
  const at = Date.now();
  const [update] = await db.batch([
    db.prepare(`UPDATE planned_classes SET deleted_at=?3, dismissed=1, updated_at=MAX(updated_at+1, ?3)
      WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL`)
      .bind(id, userId, at),
    audit(db, userId, actor, 'remove_class', { class_id: id }, at),
  ]);
  if (!(update?.meta?.changes ?? 0)) throw new PlannedClassError(404, 'Class not found');
}
