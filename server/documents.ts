import { Hono } from 'hono';
import { z } from 'zod';
import { diff, recordAudit } from './audit.ts';
import { requireRole } from './auth.ts';
import type { Db } from './db.ts';
import { documentNameKey } from './document-names.ts';
import { ApiError, type AppEnv, readBody, readId, text } from './http.ts';

export type DocumentType = { id: number; name: string; isActive: boolean };
/** A document chosen as required for a claim. */
export type ClaimDocument = DocumentType & { received: boolean };
export type DocumentSummary = {
  required: number;
  received: number;
  missing: string[];
};

const documentName = text(100)
  .transform((name) => name.replace(/\s+/g, ' '))
  .refine((name) => documentNameKey(name) !== '', 'invalid');

/** Either a document from the list, or the name of a new one. */
export const addDocumentSchema = z.union([
  z.strictObject({ typeId: z.int().positive() }),
  z.strictObject({ name: documentName }),
]);
export const receivedSchema = z.strictObject({ received: z.boolean() });

export function listTypes(db: Db): DocumentType[] {
  const rows = db
    .prepare('SELECT id, name, is_active AS isActive FROM document_types ORDER BY id')
    .all() as (Omit<DocumentType, 'isActive'> & { isActive: number })[];
  return rows.map((row) => ({ ...row, isActive: row.isActive === 1 }));
}

/** The documents chosen for each claim. The caller must have checked access to the claims. */
export function loadChecklists(db: Db, claimIds: number[]): Map<number, ClaimDocument[]> {
  const rows = db
    .prepare(
      `SELECT claim_id AS claimId, document_types.id, name, is_active AS isActive, received
       FROM claim_documents JOIN document_types ON document_types.id = document_type_id
       WHERE claim_id IN (SELECT value FROM json_each(?))
       ORDER BY document_types.id`,
    )
    .all(JSON.stringify(claimIds)) as {
    claimId: number;
    id: number;
    name: string;
    isActive: number;
    received: number;
  }[];
  const checklists = new Map<number, ClaimDocument[]>(claimIds.map((id) => [id, []]));
  for (const { claimId, id, name, isActive, received } of rows) {
    checklists.get(claimId)!.push({ id, name, isActive: isActive === 1, received: received === 1 });
  }
  return checklists;
}

export function summarise(documents: ClaimDocument[]): DocumentSummary {
  const missing = documents.filter((document) => !document.received).map(({ name }) => name);
  return { required: documents.length, received: documents.length - missing.length, missing };
}

function assertNameFree(db: Db, name: string, ownId?: number) {
  const key = documentNameKey(name);
  const other = listTypes(db).find((type) => type.id !== ownId && documentNameKey(type.name) === key);
  if (other) {
    const code = other.isActive ? 'document_exists' : 'document_withdrawn';
    throw new ApiError(409, 'validation_failed', { name: code });
  }
}

/** Call inside a transaction. */
function insertType(db: Db, actorId: number, name: string): number {
  assertNameFree(db, name);
  const id = Number(db.prepare('INSERT INTO document_types (name) VALUES (?)').run(name).lastInsertRowid);
  recordAudit(db, {
    actorId,
    entityType: 'document_type',
    entityId: id,
    action: 'created',
    changes: { name: { from: null, to: name } },
  });
  return id;
}

type ClaimStatus = 'missing' | 'received' | null;
const statusOf = (document: ClaimDocument | undefined): ClaimStatus => {
  if (!document) return null;
  return document.received ? 'received' : 'missing';
};

function recordClaimDocument(
  db: Db,
  actorId: number,
  claimId: number,
  name: string,
  from: ClaimStatus,
  to: ClaimStatus,
) {
  recordAudit(db, {
    actorId,
    entityType: 'claim',
    entityId: claimId,
    action: 'document',
    // The name is copied so that renaming a document does not rewrite history.
    changes: { document: { from: null, to: name }, documentStatus: { from, to } },
  });
}

const findOnClaim = (db: Db, claimId: number, typeId: number) =>
  loadChecklists(db, [claimId])
    .get(claimId)!
    .find(({ id }) => id === typeId);

// The three functions below must be called only for a claim the actor may edit.

/** Makes a document required for a claim, creating it on the list first if it is new. */
export function addClaimDocument(
  db: Db,
  actorId: number,
  claimId: number,
  input: z.infer<typeof addDocumentSchema>,
) {
  db.transaction(() => {
    const typeId = 'typeId' in input ? input.typeId : insertType(db, actorId, input.name);
    if (findOnClaim(db, claimId, typeId)) return;
    const type = listTypes(db).find(({ id }) => id === typeId);
    // A withdrawn document cannot be chosen again.
    if (!type?.isActive) throw new ApiError(404, 'not_found');
    db.prepare('INSERT INTO claim_documents (claim_id, document_type_id) VALUES (?, ?)').run(claimId, typeId);
    recordClaimDocument(db, actorId, claimId, type.name, null, 'missing');
  }).immediate();
}

export function setDocumentReceived(
  db: Db,
  actorId: number,
  claimId: number,
  typeId: number,
  received: boolean,
) {
  db.transaction(() => {
    const document = findOnClaim(db, claimId, typeId);
    if (!document) throw new ApiError(404, 'not_found');
    if (document.received === received) return;
    db.prepare('UPDATE claim_documents SET received = ? WHERE claim_id = ? AND document_type_id = ?').run(
      received ? 1 : 0,
      claimId,
      typeId,
    );
    const to = statusOf({ ...document, received });
    recordClaimDocument(db, actorId, claimId, document.name, statusOf(document), to);
  }).immediate();
}

export function removeClaimDocument(db: Db, actorId: number, claimId: number, typeId: number) {
  db.transaction(() => {
    const document = findOnClaim(db, claimId, typeId);
    if (!document) return;
    db.prepare('DELETE FROM claim_documents WHERE claim_id = ? AND document_type_id = ?').run(claimId, typeId);
    recordClaimDocument(db, actorId, claimId, document.name, statusOf(document), null);
  }).immediate();
}

const createSchema = z.strictObject({ name: documentName });
const updateSchema = z.strictObject({ name: documentName.optional(), isActive: z.boolean().optional() });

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

/** Managing the list itself. Advisors add to it only through one of their claims. */
export const documentTypeRoutes = new Hono<AppEnv>()
  .use(requireRole('manager'))
  .get('/', (c) => c.json({ documentTypes: listTypes(c.var.db) }))
  .post('/', async (c) => {
    const { name } = await readBody(c, createSchema);
    c.var.db.transaction(() => insertType(c.var.db, c.var.user.id, name)).immediate();
    return c.json({ documentTypes: listTypes(c.var.db) }, 201);
  })
  .patch('/:id', async (c) => {
    const patch = await readBody(c, updateSchema);
    updateType(c.var.db, c.var.user.id, readId(c), patch);
    return c.json({ documentTypes: listTypes(c.var.db) });
  });
