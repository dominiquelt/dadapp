import { Hono } from 'hono';
import { z } from 'zod';
import { diff, recordAudit } from './audit.ts';
import { requireRole } from './auth.ts';
import type { Db } from './db.ts';
import { ApiError, type AppEnv, readBody, readId, text } from './http.ts';
import { findUser, type User } from './users.ts';

export type Claim = {
  id: number;
  claimNumber: string;
  registrationNumber: string;
  make: string;
  model: string;
  authorId: number;
  authorName: string;
  assigneeId: number;
  assigneeName: string;
  createdAt: string;
};

const selectClaims = `
  SELECT claims.id, claims.claim_number AS claimNumber,
    claims.registration_number AS registrationNumber, claims.make, claims.model,
    claims.author_id AS authorId, author.full_name AS authorName,
    claims.assignee_id AS assigneeId, assignee.full_name AS assigneeName,
    claims.created_at AS createdAt
  FROM claims
  JOIN users AS author ON author.id = claims.author_id
  JOIN users AS assignee ON assignee.id = claims.assignee_id`;

const createSchema = z.strictObject({
  claimNumber: text(100),
  // Stored without spaces so that "WX 12345" and "wx12345" are the same vehicle.
  registrationNumber: text(20).transform((value) => value.replace(/\s+/g, '').toUpperCase()),
  make: text(100),
  model: text(100),
});
const updateSchema = createSchema.partial();
const assigneeSchema = z.strictObject({ assigneeId: z.int().positive() });
// Managers may choose the advisor straight away; until they do, the claim is their own.
const managerCreateSchema = createSchema.extend(assigneeSchema.partial().shape);

/**
 * Loads a claim the user may see and edit: managers all, advisors only claims they created or are
 * assigned to. Everything that belongs to a claim (documents, photos, estimates...) must go
 * through this function. Hidden claims look the same as missing ones.
 */
export function findAccessibleClaim(db: Db, user: User, id: number): Claim {
  const claim = db.prepare(`${selectClaims} WHERE claims.id = ?`).get(id) as Claim | undefined;
  const visible = user.role === 'manager' || claim?.authorId === user.id || claim?.assigneeId === user.id;
  if (!claim || !visible) throw new ApiError(404, 'not_found');
  return claim;
}

function assertActiveAdvisor(db: Db, id: number) {
  const user = findUser(db, id);
  if (!user?.isActive || user.role !== 'advisor') {
    throw new ApiError(400, 'validation_failed', { assigneeId: 'invalid_assignee' });
  }
}

function listClaims(db: Db, user: User, scope: 'mine' | 'all'): Claim[] {
  if (scope === 'all') {
    if (user.role !== 'manager') throw new ApiError(403, 'forbidden');
    return db.prepare(`${selectClaims} ORDER BY claims.created_at DESC, claims.id DESC`).all() as Claim[];
  }
  return db
    .prepare(
      `${selectClaims} WHERE claims.author_id = :id OR claims.assignee_id = :id
       ORDER BY claims.created_at DESC, claims.id DESC`,
    )
    .all({ id: user.id }) as Claim[];
}

function createClaim(db: Db, author: User, input: z.infer<typeof managerCreateSchema>): Claim {
  return db
    .transaction(() => {
      if (input.assigneeId !== undefined) assertActiveAdvisor(db, input.assigneeId);
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO claims
             (claim_number, registration_number, make, model, author_id, assignee_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.claimNumber,
          input.registrationNumber,
          input.make,
          input.model,
          author.id,
          input.assigneeId ?? author.id,
          new Date().toISOString(),
        );
      const entityId = Number(lastInsertRowid);
      recordAudit(db, { actorId: author.id, entityType: 'claim', entityId, action: 'created' });
      return findAccessibleClaim(db, author, entityId);
    })
    .immediate();
}

function updateClaim(db: Db, actor: User, id: number, patch: z.infer<typeof updateSchema>): Claim {
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      const changes = diff<Claim>(before, patch);
      if (Object.keys(changes).length === 0) return before;
      const after = { ...before, ...patch };
      db.prepare(
        'UPDATE claims SET claim_number = ?, registration_number = ?, make = ?, model = ? WHERE id = ?',
      ).run(after.claimNumber, after.registrationNumber, after.make, after.model, id);
      recordAudit(db, { actorId: actor.id, entityType: 'claim', entityId: id, action: 'updated', changes });
      return findAccessibleClaim(db, actor, id);
    })
    .immediate();
}

function assignClaim(db: Db, actor: User, id: number, assigneeId: number): Claim {
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      assertActiveAdvisor(db, assigneeId);
      const changes = diff<Claim>(before, { assigneeId });
      if (Object.keys(changes).length === 0) return before;
      db.prepare('UPDATE claims SET assignee_id = ? WHERE id = ?').run(assigneeId, id);
      recordAudit(db, { actorId: actor.id, entityType: 'claim', entityId: id, action: 'assigned', changes });
      return findAccessibleClaim(db, actor, id);
    })
    .immediate();
}

export const claimRoutes = new Hono<AppEnv>()
  .get('/', (c) => {
    const { db, user } = c.var;
    const scope = c.req.query('scope') ?? (user.role === 'manager' ? 'all' : 'mine');
    if (scope !== 'mine' && scope !== 'all') {
      throw new ApiError(400, 'validation_failed', { scope: 'invalid' });
    }
    return c.json({ claims: listClaims(db, user, scope) });
  })
  .get('/:id', (c) => c.json({ claim: findAccessibleClaim(c.var.db, c.var.user, readId(c)) }))
  .post('/', async (c) => {
    const schema = c.var.user.role === 'manager' ? managerCreateSchema : createSchema;
    const input = await readBody(c, schema);
    return c.json({ claim: createClaim(c.var.db, c.var.user, input) }, 201);
  })
  .patch('/:id', async (c) => {
    const patch = await readBody(c, updateSchema);
    return c.json({ claim: updateClaim(c.var.db, c.var.user, readId(c), patch) });
  })
  .put('/:id/assignee', requireRole('manager'), async (c) => {
    const { assigneeId } = await readBody(c, assigneeSchema);
    return c.json({ claim: assignClaim(c.var.db, c.var.user, readId(c), assigneeId) });
  });
