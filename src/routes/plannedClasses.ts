// Studio classes on the plan (classes-on-the-plan P0). Thin wrappers over
// the db.ts facade; src/services/plannedClasses.ts owns the rules.
import { Hono } from 'hono';
import type { HonoEnv } from '../types';
import {
  PLANNED_CLASS_LIMITS,
  PlannedClassError,
  dayNumber,
  isCivilDate,
} from '../services/plannedClasses';
import {
  listPlannedClasses,
  parseCalendarClassSync,
  removePlannedClass,
  setPlannedClassAttendance,
  syncCalendarClasses,
} from '../db';

export const plannedClassRoutes = new Hono<HonoEnv>();
plannedClassRoutes.use('/classes', async (c, next) => { c.header('Cache-Control', 'no-store'); await next(); });
plannedClassRoutes.use('/classes/*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next(); });
plannedClassRoutes.onError((error, c) => {
  if (error instanceof PlannedClassError) return c.json({ error: error.message }, error.status);
  throw error;
});

async function body(c: { req: { json(): Promise<unknown> } }): Promise<unknown> {
  try { return await c.req.json(); } catch { throw new PlannedClassError(400, 'Expected a JSON object'); }
}

// The classes on dates from..to (both required, at most 120 days apart).
plannedClassRoutes.get('/classes', async (c) => {
  const from = c.req.query('from');
  const to = c.req.query('to');
  if (!isCivilDate(from) || !isCivilDate(to) || from > to) throw new PlannedClassError(400, 'from and to must be dates');
  if (dayNumber(to) - dayNumber(from) + 1 > PLANNED_CLASS_LIMITS.windowDays) {
    throw new PlannedClassError(400, `The window must cover 1 to ${PLANNED_CLASS_LIMITS.windowDays} days`);
  }
  return c.json({ classes: await listPlannedClasses(c.env.DB, c.get('userId'), from, to) });
});

// The phone's matched calendar classes for one window of dates.
plannedClassRoutes.put('/classes/calendar', async (c) => {
  const input = parseCalendarClassSync(await body(c));
  return c.json({ classes: await syncCalendarClasses(c.env.DB, c.get('userId'), input) });
});

plannedClassRoutes.put('/classes/:id/attendance', async (c) => {
  const b = await body(c);
  const attendance = b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>).attendance : undefined;
  if (attendance !== 'went' && attendance !== 'missed' && attendance !== null) {
    throw new PlannedClassError(400, 'attendance must be went, missed or null');
  }
  return c.json(await setPlannedClassAttendance(c.env.DB, c.get('userId'), c.req.param('id'), attendance, c.get('appClient')));
});

plannedClassRoutes.delete('/classes/:id', async (c) => {
  await removePlannedClass(c.env.DB, c.get('userId'), c.req.param('id'), c.get('appClient'));
  return c.json({ ok: true });
});
