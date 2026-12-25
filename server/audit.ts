import type { Db } from './db.ts';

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
