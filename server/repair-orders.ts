import { z } from 'zod';
import { assertUnchanged, diff, recordAudit } from './audit.ts';
import type { Db } from './db.ts';
import { ApiError, calendarDate, notes } from './http.ts';
import { type RepairOrder, repairOrderStatuses } from './statuses.ts';
import { toWarsaw } from './warsaw.ts';

export const repairOrderSchema = z.strictObject({
  createdOn: calendarDate,
  status: z.enum(repairOrderStatuses),
  notes,
});
type Input = z.infer<typeof repairOrderSchema>;

/** The repair orders of each claim. The caller must have checked access to the claims. */
export function loadRepairOrders(db: Db, claimIds: number[]): Map<number, RepairOrder[]> {
  const rows = db
    .prepare(
      `SELECT id, claim_id AS claimId, created_on AS createdOn, status, notes FROM repair_orders
       WHERE claim_id IN (SELECT value FROM json_each(?))
       ORDER BY created_on, id`,
    )
    .all(JSON.stringify(claimIds)) as (RepairOrder & { claimId: number })[];
  const orders = new Map<number, RepairOrder[]>(claimIds.map((id) => [id, []]));
  for (const { claimId, ...order } of rows) orders.get(claimId)!.push(order);
  return orders;
}

/**
 * Creates a repair order, or changes the one with `orderId`. Call only for a claim the actor may
 * edit.
 */
export function saveRepairOrder(
  db: Db,
  actorId: number,
  claimId: number,
  input: Input,
  orderId?: number,
  version: number | null = null,
) {
  db.transaction(() => {
    if (orderId !== undefined) assertUnchanged(db, claimId, version, ['repair_order'], orderId);
    const before =
      orderId === undefined
        ? undefined
        : loadRepairOrders(db, [claimId]).get(claimId)!.find(({ id }) => id === orderId);
    // An order of another claim looks the same as a missing one.
    if (orderId !== undefined && !before) throw new ApiError(404, 'not_found');
    const next = { ...input, notes: input.notes ?? before?.notes ?? '' };
    const changed = diff<Omit<RepairOrder, 'id'>>(before ?? { createdOn: '', status: 'open', notes: '' }, next);
    if (before && Object.keys(changed).length === 0) return;
    if (next.createdOn !== before?.createdOn && next.createdOn > toWarsaw(Date.now()).date) {
      throw new ApiError(400, 'validation_failed', { createdOn: 'in_future' });
    }

    let id = orderId;
    if (id === undefined) {
      id = Number(
        db
          .prepare('INSERT INTO repair_orders (claim_id, created_on, status, notes) VALUES (?, ?, ?, ?)')
          .run(claimId, next.createdOn, next.status, next.notes).lastInsertRowid,
      );
    } else {
      db.prepare('UPDATE repair_orders SET created_on = ?, status = ?, notes = ? WHERE id = ?').run(
        next.createdOn,
        next.status,
        next.notes,
        id,
      );
    }
    recordAudit(db, {
      actorId,
      entityType: 'claim',
      entityId: claimId,
      action: 'repair_order',
      changes: {
        repairOrder: { from: before ? id : null, to: id },
        ...(changed.createdOn && { repairOrderDate: { from: before?.createdOn ?? null, to: next.createdOn } }),
        // A new order always states its status, also when it is the first one in the list.
        ...((!before || changed.status) && {
          repairOrderStatus: { from: before?.status ?? null, to: next.status },
        }),
        ...(changed.notes && { notes: changed.notes }),
      },
    });
  }).immediate();
}
