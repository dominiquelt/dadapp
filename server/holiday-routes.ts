import { Hono } from 'hono';
import { z } from 'zod';
import { recordAudit } from './audit.ts';
import { requireRole } from './auth.ts';
import type { Db } from './db.ts';
import { ApiError, type AppEnv, calendarDate, readBody, text } from './http.ts';

export type Holiday = { date: string; name: string };

const holidaySchema = z.strictObject({ date: calendarDate, name: text(100) });

/** The audit log identifies records by number: 2026-12-25 becomes 20261225. */
const auditId = (date: string) => Number(date.replaceAll('-', ''));

function addHoliday(db: Db, actorId: number, { date, name }: Holiday) {
  db.transaction(() => {
    if (db.prepare('SELECT 1 FROM holidays WHERE date = ?').get(date)) {
      throw new ApiError(409, 'validation_failed', { date: 'holiday_exists' });
    }
    db.prepare('INSERT INTO holidays (date, name) VALUES (?, ?)').run(date, name);
    recordAudit(db, {
      actorId,
      entityType: 'holiday',
      entityId: auditId(date),
      action: 'created',
      changes: { name: { from: null, to: name } },
    });
  }).immediate();
}

function removeHoliday(db: Db, actorId: number, date: string) {
  db.transaction(() => {
    const name = db.prepare('SELECT name FROM holidays WHERE date = ?').pluck().get(date);
    if (name === undefined) throw new ApiError(404, 'not_found');
    db.prepare('DELETE FROM holidays WHERE date = ?').run(date);
    recordAudit(db, {
      actorId,
      entityType: 'holiday',
      entityId: auditId(date),
      action: 'deleted',
      changes: { name: { from: name, to: null } },
    });
  }).immediate();
}

export const holidayRoutes = new Hono<AppEnv>()
  .use(requireRole('manager'))
  .get('/', (c) => {
    const holidays = c.var.db.prepare('SELECT date, name FROM holidays ORDER BY date').all();
    return c.json({ holidays: holidays as Holiday[] });
  })
  .post('/', async (c) => {
    const holiday = await readBody(c, holidaySchema);
    addHoliday(c.var.db, c.var.user.id, holiday);
    return c.json({ holiday }, 201);
  })
  .delete('/:date', (c) => {
    removeHoliday(c.var.db, c.var.user.id, c.req.param('date'));
    return c.json({ ok: true });
  });
