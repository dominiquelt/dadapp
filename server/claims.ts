import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { diff, recordAudit } from './audit.ts';
import { requireRole } from './auth.ts';
import type { Db } from './db.ts';
import { approvalDeadline, assessmentDeadline, type Deadline, loadCalendar } from './deadlines.ts';
import {
  ApiError,
  type AppEnv,
  calendarDate,
  localDateTime,
  readBody,
  readId,
  text,
} from './http.ts';
import { findUser, type User } from './users.ts';
import { fromWarsaw, toWarsaw } from './warsaw.ts';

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
  estimateCreatedAt: string | null;
  estimateApprovedOn: string | null;
};

export type ClaimView = Claim & {
  assessmentDeadline: Deadline;
  /** Null until there is an estimate to approve. */
  approvalDeadline: Deadline | null;
};

export type TimelineEntry = {
  id: number;
  at: string;
  /** Null for changes made from the command line on the server. */
  actorName: string | null;
  action: string;
  changes: Record<string, { from: string | null; to: string | null }>;
};

const selectClaims = `
  SELECT claims.id, claims.claim_number AS claimNumber,
    claims.registration_number AS registrationNumber, claims.make, claims.model,
    claims.author_id AS authorId, author.full_name AS authorName,
    claims.assignee_id AS assigneeId, assignee.full_name AS assigneeName,
    claims.created_at AS createdAt, claims.estimate_created_at AS estimateCreatedAt,
    claims.estimate_approved_on AS estimateApprovedOn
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
const estimateSchema = z.strictObject({ createdAt: localDateTime.nullable() });
const approvalSchema = z.strictObject({ approvedOn: calendarDate.nullable() });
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

const invalidField = (field: string, code: string) =>
  new ApiError(400, 'validation_failed', { [field]: code });

// Forms have minute precision, so times are compared at that precision.
const minute = (instant: string) => instant.slice(0, 16);

/**
 * Records, corrects or (with null) removes the estimate. `local` is Warsaw time. The estimate cannot
 * be older than the claim or lie in the future.
 */
function setEstimate(db: Db, actor: User, id: number, local: string | null): Claim {
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      const [date, time] = local?.split('T') ?? [];
      const estimateCreatedAt = date && time ? fromWarsaw(date, `${time}:00`) : null;
      const unchanged =
        estimateCreatedAt && before.estimateCreatedAt
          ? minute(estimateCreatedAt) === minute(before.estimateCreatedAt)
          : estimateCreatedAt === before.estimateCreatedAt;
      if (unchanged) return before;
      if (estimateCreatedAt) {
        const fail = (code: string) => invalidField('createdAt', code);
        if (minute(estimateCreatedAt) < minute(before.createdAt)) throw fail('before_claim');
        if (Date.parse(estimateCreatedAt) > Date.now()) throw fail('in_future');
        if (before.estimateApprovedOn && toWarsaw(estimateCreatedAt).date > before.estimateApprovedOn) {
          throw fail('after_approval');
        }
      } else if (before.estimateApprovedOn) {
        throw new ApiError(409, 'approval_recorded');
      }
      db.prepare('UPDATE claims SET estimate_created_at = ? WHERE id = ?').run(estimateCreatedAt, id);
      recordAudit(db, {
        actorId: actor.id,
        entityType: 'claim',
        entityId: id,
        action: 'estimate',
        changes: diff<Claim>(before, { estimateCreatedAt }),
      });
      return findAccessibleClaim(db, actor, id);
    })
    .immediate();
}

/** Records, corrects or (with null) removes the insurer's approval of the estimate. */
function setApproval(db: Db, actor: User, id: number, approvedOn: string | null): Claim {
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      if (approvedOn === before.estimateApprovedOn) return before;
      if (approvedOn) {
        if (!before.estimateCreatedAt) throw new ApiError(409, 'estimate_missing');
        if (approvedOn < toWarsaw(before.estimateCreatedAt).date) {
          throw invalidField('approvedOn', 'before_estimate');
        }
        if (approvedOn > toWarsaw(Date.now()).date) throw invalidField('approvedOn', 'in_future');
      }
      db.prepare('UPDATE claims SET estimate_approved_on = ? WHERE id = ?').run(approvedOn, id);
      recordAudit(db, {
        actorId: actor.id,
        entityType: 'claim',
        entityId: id,
        action: 'approval',
        changes: diff<Claim>(before, { estimateApprovedOn: approvedOn }),
      });
      return findAccessibleClaim(db, actor, id);
    })
    .immediate();
}

/** The claim's history, oldest first, with advisor ids replaced by names. */
function readTimeline(db: Db, user: User, id: number): TimelineEntry[] {
  findAccessibleClaim(db, user, id);
  const rows = db
    .prepare(
      `SELECT audit_log.id, audit_log.created_at AS at, users.full_name AS actorName,
         audit_log.action, audit_log.changes
       FROM audit_log LEFT JOIN users ON users.id = audit_log.actor_id
       WHERE entity_type = 'claim' AND entity_id = ?
       ORDER BY audit_log.id`,
    )
    .all(id) as (Omit<TimelineEntry, 'changes'> & { changes: string })[];
  return rows.map((row) => {
    const changes = JSON.parse(row.changes);
    const { assigneeId } = changes;
    if (assigneeId) {
      changes.assigneeId = {
        from: findUser(db, assigneeId.from)?.fullName ?? null,
        to: findUser(db, assigneeId.to)?.fullName ?? null,
      };
    }
    return { ...row, changes };
  });
}

/** Adds the deadlines. Only managers are told that a year's holidays are missing. */
function present(db: Db, user: User, claims: Claim[]): ClaimView[] {
  const calendar = loadCalendar(db);
  const forUser = (deadline: Deadline) => ({
    ...deadline,
    holidaysMissing: user.role === 'manager' && deadline.holidaysMissing,
  });
  return claims.map((claim) => ({
    ...claim,
    assessmentDeadline: forUser(
      assessmentDeadline(calendar, claim.createdAt, claim.estimateCreatedAt),
    ),
    approvalDeadline:
      claim.estimateCreatedAt === null
        ? null
        : forUser(approvalDeadline(calendar, claim.estimateCreatedAt, claim.estimateApprovedOn)),
  }));
}

const respond = (c: Context<AppEnv>, claim: Claim, status: 200 | 201 = 200) =>
  c.json({ claim: present(c.var.db, c.var.user, [claim])[0]! }, status);

export const claimRoutes = new Hono<AppEnv>()
  .get('/', (c) => {
    const { db, user } = c.var;
    const scope = c.req.query('scope') ?? (user.role === 'manager' ? 'all' : 'mine');
    if (scope !== 'mine' && scope !== 'all') {
      throw new ApiError(400, 'validation_failed', { scope: 'invalid' });
    }
    return c.json({ claims: present(db, user, listClaims(db, user, scope)) });
  })
  .get('/:id', (c) => respond(c, findAccessibleClaim(c.var.db, c.var.user, readId(c))))
  .get('/:id/timeline', (c) =>
    c.json({ entries: readTimeline(c.var.db, c.var.user, readId(c)) }),
  )
  .post('/', async (c) => {
    const schema = c.var.user.role === 'manager' ? managerCreateSchema : createSchema;
    const input = await readBody(c, schema);
    return respond(c, createClaim(c.var.db, c.var.user, input), 201);
  })
  .patch('/:id', async (c) => {
    const patch = await readBody(c, updateSchema);
    return respond(c, updateClaim(c.var.db, c.var.user, readId(c), patch));
  })
  .put('/:id/assignee', requireRole('manager'), async (c) => {
    const { assigneeId } = await readBody(c, assigneeSchema);
    return respond(c, assignClaim(c.var.db, c.var.user, readId(c), assigneeId));
  })
  .put('/:id/estimate', async (c) => {
    const { createdAt } = await readBody(c, estimateSchema);
    return respond(c, setEstimate(c.var.db, c.var.user, readId(c), createdAt));
  })
  .put('/:id/approval', async (c) => {
    const { approvedOn } = await readBody(c, approvalSchema);
    return respond(c, setApproval(c.var.db, c.var.user, readId(c), approvedOn));
  });
