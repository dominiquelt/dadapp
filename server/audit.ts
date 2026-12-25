import type { Db } from './db.ts';
import { ApiError } from './http.ts';

type Changes = Record<string, { from: unknown; to: unknown }>;

/** Call inside the same transaction as the change it describes. */
export function recordAudit(
  db: Db,
  entry: {
    actorId: number | null;
    entityType: 'user' | 'claim' | 'holiday' | 'document_type';
    entityId: number;
    action: string;
    changes?: Changes;
  },
) {
  db.prepare(
    `INSERT INTO audit_log (created_at, actor_id, entity_type, entity_id, action, changes)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    new Date().toISOString(),
    entry.actorId,
    entry.entityType,
    entry.entityId,
    entry.action,
    JSON.stringify(entry.changes ?? {}),
  );
}

/**
 * Refuses to save a form that was opened before someone else changed the same part of the claim, as
 * it would silently undo their change. `version` is the claim's version the form was opened with;
 * null skips the check. Call inside the same transaction as the change.
 */
export function assertUnchanged(
  db: Db,
  claimId: number,
  version: number | null,
  actions: string[],
  repairOrderId: number | null = null,
) {
  if (version === null) return;
  const newer = db
    .prepare(
      `SELECT 1 FROM audit_log
       WHERE entity_type = 'claim' AND entity_id = :claimId AND id > :version
         AND action IN (SELECT value FROM json_each(:actions))
         AND (:repairOrderId IS NULL OR json_extract(changes, '$.repairOrder.to') = :repairOrderId)`,
    )
    .get({ claimId, version, actions: JSON.stringify(actions), repairOrderId });
  if (newer) throw new ApiError(409, 'claim_changed');
}

/** Lists the fields of `patch` whose value differs from `before`. */
export function diff<T extends object>(before: T, patch: Partial<T>): Changes {
  const changes: Changes = {};
  for (const key of Object.keys(patch) as (keyof T & string)[]) {
    if (patch[key] !== undefined && patch[key] !== before[key]) {
      changes[key] = { from: before[key], to: patch[key] };
    }
  }
  return changes;
}
