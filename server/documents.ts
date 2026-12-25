import { Hono } from 'hono';
import { z } from 'zod';
import { diff, recordAudit } from './audit.ts';
import { requireRole } from './auth.ts';
import type { Db } from './db.ts';
import { ApiError, type AppEnv, readBody, readId, text } from './http.ts';

export type DocumentStatus = 'missing' | 'received' | 'not_applicable';
export type DocumentType = { id: number; name: string; isActive: boolean };
export type ClaimDocument = DocumentType & { status: DocumentStatus };
export type DocumentSummary = {
  /** Documents this claim needs: received and missing together. */
  required: number;
  received: number;
  missing: string[];
};

export const documentStatusSchema = z.strictObject({
  status: z.enum(['missing', 'received', 'not_applicable']),
});

function listTypes(db: Db): DocumentType[] {
  const rows = db
    .prepare('SELECT id, name, is_active AS isActive FROM document_types ORDER BY id')
    .all() as (Omit<DocumentType, 'isActive'> & { isActive: number })[];
  return rows.map((row) => ({ ...row, isActive: row.isActive === 1 }));
}

/**
 * Each claim's checklist. A withdrawn document type stays only on the claims that already received
 * it or were told it does not apply. The caller must have checked access to the claims.
 */
export function loadChecklists(db: Db, claimIds: number[]): Map<number, ClaimDocument[]> {
  const types = listTypes(db);
  const rows = db
    .prepare(
      `SELECT claim_id AS claimId, document_type_id AS typeId, status FROM claim_documents
       WHERE claim_id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(claimIds)) as { claimId: number; typeId: number; status: DocumentStatus }[];
  const statuses = new Map(rows.map((row) => [`${row.claimId}:${row.typeId}`, row.status]));
  return new Map(
    claimIds.map((claimId) => [
      claimId,
      types.flatMap((type) => {
        const status = statuses.get(`${claimId}:${type.id}`);
        return status || type.isActive ? [{ ...type, status: status ?? 'missing' }] : [];
      }),
    ]),
  );
}

export function summarise(documents: ClaimDocument[]): DocumentSummary {
  const received = documents.filter((document) => document.status === 'received').length;
  const missing = documents.filter((document) => document.status === 'missing').map(({ name }) => name);
  return { required: received + missing.length, received, missing };
}

/** Call only for a claim the actor may edit. */
export function setDocumentStatus(
  db: Db,
  actorId: number,
  claimId: number,
  typeId: number,
  status: DocumentStatus,
) {
  db.transaction(() => {
    const document = loadChecklists(db, [claimId])
      .get(claimId)!
      .find(({ id }) => id === typeId);
    if (!document) throw new ApiError(404, 'not_found');
    if (document.status === status) return;
    if (status === 'missing') {
      db.prepare('DELETE FROM claim_documents WHERE claim_id = ? AND document_type_id = ?').run(claimId, typeId);
    } else {
      db.prepare(
        `INSERT INTO claim_documents (claim_id, document_type_id, status) VALUES (?, ?, ?)
         ON CONFLICT DO UPDATE SET status = excluded.status`,
      ).run(claimId, typeId, status);
    }
    recordAudit(db, {
      actorId,
      entityType: 'claim',
      entityId: claimId,
      action: 'document',
      // The name is copied so that renaming a document does not rewrite history.
      changes: {
        document: { from: null, to: document.name },
        documentStatus: { from: document.status, to: status },
      },
    });
  }).immediate();
}

const fold = (value: string) => value.toLocaleLowerCase('pl');

function assertNameFree(db: Db, name: string, ownId?: number) {
  // Compared here because SQLite ignores the case of ASCII letters only.
  if (listTypes(db).some((type) => type.id !== ownId && fold(type.name) === fold(name))) {
    throw new ApiError(409, 'validation_failed', { name: 'document_exists' });
  }
}

const createSchema = z.strictObject({ name: text(100) });
const updateSchema = z.strictObject({ name: text(100).optional(), isActive: z.boolean().optional() });

function createType(db: Db, actorId: number, name: string) {
  db.transaction(() => {
    assertNameFree(db, name);
    const { lastInsertRowid } = db.prepare('INSERT INTO document_types (name) VALUES (?)').run(name);
    recordAudit(db, {
      actorId,
      entityType: 'document_type',
      entityId: Number(lastInsertRowid),
      action: 'created',
      changes: { name: { from: null, to: name } },
    });
  }).immediate();
}

function updateType(db: Db, actorId: number, id: number, patch: z.infer<typeof updateSchema>) {
  db.transaction(() => {
    const before = listTypes(db).find((type) => type.id === id);
    if (!before) throw new ApiError(404, 'not_found');
    if (patch.name !== undefined) assertNameFree(db, patch.name, id);
    const changes = diff<DocumentType>(before, patch);
    if (Object.keys(changes).length === 0) return;
    const after = { ...before, ...patch };
    db.prepare('UPDATE document_types SET name = ?, is_active = ? WHERE id = ?').run(
      after.name,
      after.isActive ? 1 : 0,
      id,
    );
    recordAudit(db, { actorId, entityType: 'document_type', entityId: id, action: 'updated', changes });
  }).immediate();
}

export const documentTypeRoutes = new Hono<AppEnv>()
  .use(requireRole('manager'))
  .get('/', (c) => c.json({ documentTypes: listTypes(c.var.db) }))
  .post('/', async (c) => {
    const { name } = await readBody(c, createSchema);
    createType(c.var.db, c.var.user.id, name);
    return c.json({ documentTypes: listTypes(c.var.db) }, 201);
  })
  .patch('/:id', async (c) => {
    const patch = await readBody(c, updateSchema);
    updateType(c.var.db, c.var.user.id, readId(c), patch);
    return c.json({ documentTypes: listTypes(c.var.db) });
  });
