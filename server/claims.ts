import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { assertUnchanged, diff, recordAudit } from './audit.ts';
import { requireRole } from './auth.ts';
import type { Db } from './db.ts';
import { approvalDeadline, assessmentDeadline, type Deadline, loadCalendar } from './deadlines.ts';
import {
  ApiError,
  type AppEnv,
  calendarDate,
  localDateTime,
  notes,
  readBody,
  readId,
  readVersion,
  text,
} from './http.ts';
import {
  addClaimDocument,
  addDocumentSchema,
  type DocumentSummary,
  listTypes,
  loadChecklists,
  receivedSchema,
  removeClaimDocument,
  setDocumentReceived,
  summarise,
} from './documents.ts';
import { type EstimateField, estimateFields, type EstimateValues } from './estimate.ts';
import { loadRepairOrders, repairOrderSchema, saveRepairOrder } from './repair-orders.ts';
import {
  type ApprovalStatus,
  approvalStatuses,
  liabilityStatuses,
  type LiabilityStatus,
  type PartsStatus,
  partsStatuses,
  type RepairOrder,
} from './statuses.ts';
import { findUser, type User } from './users.ts';
import { fromWarsaw, toWarsaw } from './warsaw.ts';

export type Claim = {
  id: number;
  /** The number of the claim's latest history entry, so it grows with every change. */
  version: number;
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
  approvalStatus: ApprovalStatus;
  approvalNotes: string;
  liabilityStatus: LiabilityStatus;
  liabilityInquiryOn: string | null;
  /** When the insurer confirmed or denied liability. */
  liabilityAnsweredOn: string | null;
  partsStatus: PartsStatus;
  partsOrderedOn: string | null;
  partsNotes: string;
  inspectionDate: string | null;
  inspectionDone: boolean;
  /** When the car was handed back to the customer. The claim is closed once this is set. */
  releasedOn: string | null;
} & EstimateValues;

export type ClaimView = Claim & {
  assessmentDeadline: Deadline;
  /** Null until there is an estimate to approve. */
  approvalDeadline: Deadline | null;
  documents: DocumentSummary;
  repairOrders: RepairOrder[];
};

export type TimelineEntry = {
  id: number;
  at: string;
  /** Null for changes made from the command line on the server. */
  actorName: string | null;
  action: string;
  changes: Record<string, { from: string | number | boolean | null; to: string | number | boolean | null }>;
};

const estimateColumns: Record<EstimateField, string> = {
  totalNet: 'estimate_total_net',
  bodyworkHours: 'estimate_bodywork_hours',
  paintingHours: 'estimate_painting_hours',
  paintingMaterialsCost: 'estimate_painting_materials',
  partsCost: 'estimate_parts_cost',
};

const selectClaims = `
  SELECT claims.id,
    (SELECT coalesce(max(audit_log.id), 0) FROM audit_log
     WHERE entity_type = 'claim' AND entity_id = claims.id) AS version,
    claims.claim_number AS claimNumber,
    claims.registration_number AS registrationNumber, claims.make, claims.model,
    claims.author_id AS authorId, author.full_name AS authorName,
    claims.assignee_id AS assigneeId, assignee.full_name AS assigneeName,
    claims.created_at AS createdAt, claims.estimate_created_at AS estimateCreatedAt,
    claims.estimate_approved_on AS estimateApprovedOn,
    CASE WHEN claims.estimate_approved_on IS NULL THEN claims.approval_status ELSE 'approved' END
      AS approvalStatus,
    claims.approval_notes AS approvalNotes,
    claims.liability_status AS liabilityStatus, claims.liability_inquiry_on AS liabilityInquiryOn,
    claims.liability_answered_on AS liabilityAnsweredOn,
    claims.parts_status AS partsStatus, claims.parts_ordered_on AS partsOrderedOn,
    claims.parts_notes AS partsNotes,
    claims.inspection_date AS inspectionDate, claims.inspection_done AS inspectionDone,
    claims.released_on AS releasedOn,
    ${estimateFields.map((field) => `claims.${estimateColumns[field]} / 100.0 AS ${field}`).join(', ')}
  FROM claims
  JOIN users AS author ON author.id = claims.author_id
  JOIN users AS assignee ON assignee.id = claims.assignee_id`;

type ClaimRow = Omit<Claim, 'inspectionDone'> & { inspectionDone: number };
const toClaim = (row: ClaimRow): Claim => ({ ...row, inspectionDone: row.inspectionDone === 1 });

const createSchema = z.strictObject({
  claimNumber: text(100),
  // Stored without spaces so that "WX 12345" and "wx12345" are the same vehicle.
  registrationNumber: text(20).transform((value) => value.replace(/\s+/g, '').toUpperCase()),
  make: text(100),
  model: text(100),
});
const updateSchema = createSchema.partial();
const assigneeSchema = z.strictObject({ assigneeId: z.int().positive() });
/** An optional number with at most two decimals. Omitted keeps the stored value; null clears it. */
const amount = (max: number) =>
  z
    .number({ error: 'invalid_number' })
    .min(0, 'invalid_number')
    .max(max, 'number_too_big')
    .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, 'invalid_number')
    .nullable()
    .optional();
const maxMoney = 100_000_000;
const maxHours = 10_000;
const estimateSchema = z.strictObject({
  createdAt: localDateTime.nullable(),
  totalNet: amount(maxMoney),
  bodyworkHours: amount(maxHours),
  paintingHours: amount(maxHours),
  paintingMaterialsCost: amount(maxMoney),
  partsCost: amount(maxMoney),
});
const inspectionSchema = z.strictObject({ date: calendarDate.nullable(), done: z.boolean() });
const releaseSchema = z.strictObject({ releasedOn: calendarDate.nullable() });
const approvalSchema = z.strictObject({
  status: z.enum(approvalStatuses),
  approvedOn: calendarDate.nullable().optional(),
  notes,
});
const liabilitySchema = z.strictObject({
  status: z.enum(liabilityStatuses),
  inquiryOn: calendarDate.nullable(),
  answeredOn: calendarDate.nullable(),
});
const partsSchema = z.strictObject({
  status: z.enum(partsStatuses),
  orderedOn: calendarDate.nullable(),
  notes,
});
// Managers may choose the advisor straight away; until they do, the claim is their own.
const managerCreateSchema = createSchema.extend(assigneeSchema.partial().shape);

/**
 * Loads a claim the user may see and edit: managers all, advisors only claims they created or are
 * assigned to. Everything that belongs to a claim (documents, photos, estimates...) must go
 * through this function. Hidden claims look the same as missing ones.
 */
export function findAccessibleClaim(db: Db, user: User, id: number): Claim {
  const row = db.prepare(`${selectClaims} WHERE claims.id = ?`).get(id) as ClaimRow | undefined;
  const claim = row && toClaim(row);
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
  if (scope === 'all' && user.role !== 'manager') throw new ApiError(403, 'forbidden');
  const where = scope === 'all' ? '' : 'WHERE claims.author_id = :id OR claims.assignee_id = :id';
  const statement = db.prepare(`${selectClaims} ${where} ORDER BY claims.created_at DESC, claims.id DESC`);
  const rows = scope === 'all' ? statement.all() : statement.all({ id: user.id });
  return (rows as ClaimRow[]).map(toClaim);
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

function updateClaim(
  db: Db,
  actor: User,
  id: number,
  patch: z.infer<typeof updateSchema>,
  version: number | null,
): Claim {
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      assertUnchanged(db, id, version, ['updated']);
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

function assignClaim(
  db: Db,
  actor: User,
  id: number,
  assigneeId: number,
  version: number | null,
): Claim {
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      assertUnchanged(db, id, version, ['assigned']);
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
 * Records, corrects or (with a null date) removes the estimate and its values. `createdAt` is Warsaw
 * time. The estimate cannot be older than the claim or lie in the future.
 */
function setEstimate(
  db: Db,
  actor: User,
  id: number,
  input: z.infer<typeof estimateSchema>,
  version: number | null,
): Claim {
  const { createdAt: local, ...values } = input;
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      assertUnchanged(db, id, version, ['estimate']);
      const [date, time] = local?.split('T') ?? [];
      let estimateCreatedAt = date && time ? fromWarsaw(date, `${time}:00`) : null;
      if (
        estimateCreatedAt &&
        before.estimateCreatedAt &&
        minute(estimateCreatedAt) === minute(before.estimateCreatedAt)
      ) {
        estimateCreatedAt = before.estimateCreatedAt;
      }
      // Removing the estimate removes its values with it.
      const next: Partial<Claim> = { estimateCreatedAt };
      for (const field of estimateFields) {
        const value = estimateCreatedAt === null ? null : values[field];
        if (value !== undefined) next[field] = value === null ? null : Math.round(value * 100) / 100;
      }
      // An estimate that no longer exists cannot be awaiting or refused approval. A recorded
      // approval blocks the removal below.
      if (estimateCreatedAt === null && before.approvalStatus !== 'approved') {
        next.approvalStatus = 'not_submitted';
      }
      const changes = diff<Claim>(before, next);
      if (Object.keys(changes).length === 0) return before;
      if (changes.estimateCreatedAt) {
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
      }
      const after = { ...before, ...next };
      const columns = estimateFields.map((field) => `${estimateColumns[field]} = ?`).join(', ');
      if (changes.approvalStatus) {
        db.prepare("UPDATE claims SET approval_status = 'not_submitted' WHERE id = ?").run(id);
      }
      db.prepare(`UPDATE claims SET estimate_created_at = ?, ${columns} WHERE id = ?`).run(
        after.estimateCreatedAt,
        ...estimateFields.map((field) => {
          const value = after[field];
          return value === null ? null : Math.round(value * 100);
        }),
        id,
      );
      recordAudit(db, { actorId: actor.id, entityType: 'claim', entityId: id, action: 'estimate', changes });
      return findAccessibleClaim(db, actor, id);
    })
    .immediate();
}

/** Records the date of the vehicle inspection and whether it has taken place. */
function setInspection(
  db: Db,
  actor: User,
  id: number,
  { date, done }: z.infer<typeof inspectionSchema>,
  version: number | null,
): Claim {
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      assertUnchanged(db, id, version, ['inspection']);
      const changes = diff<Claim>(before, { inspectionDate: date, inspectionDone: done });
      if (Object.keys(changes).length === 0) return before;
      if (done && !date) throw invalidField('date', 'required');
      if (done && date! > toWarsaw(Date.now()).date) throw invalidField('date', 'in_future');
      db.prepare('UPDATE claims SET inspection_date = ?, inspection_done = ? WHERE id = ?').run(
        date,
        done ? 1 : 0,
        id,
      );
      recordAudit(db, { actorId: actor.id, entityType: 'claim', entityId: id, action: 'inspection', changes });
      return findAccessibleClaim(db, actor, id);
    })
    .immediate();
}

/**
 * Records the day the car was handed back, which closes the claim. A null date reopens a claim that
 * was closed by mistake. Nothing else about the claim has to be finished first.
 */
function setRelease(
  db: Db,
  actor: User,
  id: number,
  { releasedOn }: z.infer<typeof releaseSchema>,
  version: number | null,
): Claim {
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      assertUnchanged(db, id, version, ['release']);
      const changes = diff<Claim>(before, { releasedOn });
      if (Object.keys(changes).length === 0) return before;
      if (releasedOn && releasedOn < toWarsaw(before.createdAt).date) {
        throw invalidField('releasedOn', 'release_before_claim');
      }
      if (releasedOn && releasedOn > toWarsaw(Date.now()).date) throw invalidField('releasedOn', 'in_future');
      db.prepare('UPDATE claims SET released_on = ? WHERE id = ?').run(releasedOn, id);
      recordAudit(db, { actorId: actor.id, entityType: 'claim', entityId: id, action: 'release', changes });
      return findAccessibleClaim(db, actor, id);
    })
    .immediate();
}

/**
 * Records where the insurer's approval of the estimate stands. Only an approved estimate has an
 * approval date. The 7-day deadline keeps running in every other state.
 */
function setApproval(
  db: Db,
  actor: User,
  id: number,
  input: z.infer<typeof approvalSchema>,
  version: number | null,
): Claim {
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      // Removing the estimate also resets the approval.
      assertUnchanged(db, id, version, ['approval', 'estimate']);
      const approvedOn = input.status === 'approved' ? (input.approvedOn ?? null) : null;
      const changes = diff<Claim>(before, {
        approvalStatus: input.status,
        estimateApprovedOn: approvedOn,
        approvalNotes: input.notes,
      });
      if (Object.keys(changes).length === 0) return before;
      if (input.status !== 'not_submitted' && !before.estimateCreatedAt) {
        throw new ApiError(409, 'estimate_missing');
      }
      if (input.status === 'approved') {
        if (!approvedOn) throw invalidField('approvedOn', 'required');
        if (approvedOn < toWarsaw(before.estimateCreatedAt!).date) {
          throw invalidField('approvedOn', 'before_estimate');
        }
        if (approvedOn > toWarsaw(Date.now()).date) throw invalidField('approvedOn', 'in_future');
      }
      db.prepare(
        'UPDATE claims SET approval_status = ?, estimate_approved_on = ?, approval_notes = ? WHERE id = ?',
      ).run(
        input.status === 'approved' ? 'not_submitted' : input.status,
        approvedOn,
        input.notes ?? before.approvalNotes,
        id,
      );
      recordAudit(db, { actorId: actor.id, entityType: 'claim', entityId: id, action: 'approval', changes });
      return findAccessibleClaim(db, actor, id);
    })
    .immediate();
}

/**
 * Records the liability inquiry and the insurer's answer. A date that does not belong to the state
 * is cleared; an answer may be recorded without an inquiry.
 */
function setLiability(
  db: Db,
  actor: User,
  id: number,
  input: z.infer<typeof liabilitySchema>,
  version: number | null,
): Claim {
  const { status } = input;
  const answered = status === 'confirmed' || status === 'denied';
  const inquiryOn = status === 'not_requested' ? null : input.inquiryOn;
  const answeredOn = answered ? input.answeredOn : null;
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      assertUnchanged(db, id, version, ['liability']);
      const changes = diff<Claim>(before, {
        liabilityStatus: status,
        liabilityInquiryOn: inquiryOn,
        liabilityAnsweredOn: answeredOn,
      });
      if (Object.keys(changes).length === 0) return before;
      const today = toWarsaw(Date.now()).date;
      if (answered && !answeredOn) throw invalidField('answeredOn', 'required');
      if (!answered && status !== 'not_requested' && !inquiryOn) throw invalidField('inquiryOn', 'required');
      if (inquiryOn && inquiryOn > today) throw invalidField('inquiryOn', 'in_future');
      if (answeredOn && answeredOn > today) throw invalidField('answeredOn', 'in_future');
      if (inquiryOn && answeredOn && answeredOn < inquiryOn) {
        throw invalidField('answeredOn', 'before_inquiry');
      }
      db.prepare(
        `UPDATE claims SET liability_status = ?, liability_inquiry_on = ?, liability_answered_on = ?
         WHERE id = ?`,
      ).run(status, inquiryOn, answeredOn, id);
      recordAudit(db, { actorId: actor.id, entityType: 'claim', entityId: id, action: 'liability', changes });
      return findAccessibleClaim(db, actor, id);
    })
    .immediate();
}

/** Records the state of the replacement parts order. */
function setParts(
  db: Db,
  actor: User,
  id: number,
  input: z.infer<typeof partsSchema>,
  version: number | null,
): Claim {
  const { status } = input;
  const orderedOn = status === 'not_ordered' ? null : input.orderedOn;
  return db
    .transaction(() => {
      const before = findAccessibleClaim(db, actor, id);
      assertUnchanged(db, id, version, ['parts']);
      const changes = diff<Claim>(before, {
        partsStatus: status,
        partsOrderedOn: orderedOn,
        partsNotes: input.notes,
      });
      if (Object.keys(changes).length === 0) return before;
      if (status !== 'not_ordered' && !orderedOn) throw invalidField('orderedOn', 'required');
      if (orderedOn && orderedOn > toWarsaw(Date.now()).date) throw invalidField('orderedOn', 'in_future');
      db.prepare('UPDATE claims SET parts_status = ?, parts_ordered_on = ?, parts_notes = ? WHERE id = ?').run(
        status,
        orderedOn,
        input.notes ?? before.partsNotes,
        id,
      );
      recordAudit(db, { actorId: actor.id, entityType: 'claim', entityId: id, action: 'parts', changes });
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

/** Adds the deadlines and the document counts. Only managers are told that a year's holidays are missing. */
function present(db: Db, user: User, claims: Claim[]): ClaimView[] {
  const calendar = loadCalendar(db);
  const forUser = (deadline: Deadline) => ({
    ...deadline,
    holidaysMissing: user.role === 'manager' && deadline.holidaysMissing,
  });
  const checklists = loadChecklists(db, claims.map((claim) => claim.id));
  const orders = loadRepairOrders(db, claims.map((claim) => claim.id));
  return claims.map((claim) => ({
    ...claim,
    repairOrders: orders.get(claim.id)!,
    documents: summarise(checklists.get(claim.id)!),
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
  .get('/:id/documents', (c) => {
    const { id } = findAccessibleClaim(c.var.db, c.var.user, readId(c));
    return c.json({ documents: loadChecklists(c.var.db, [id]).get(id), options: listTypes(c.var.db) });
  })
  .post('/:id/documents', async (c) => {
    const input = await readBody(c, addDocumentSchema);
    const claim = findAccessibleClaim(c.var.db, c.var.user, readId(c));
    addClaimDocument(c.var.db, c.var.user.id, claim.id, input);
    return respond(c, findAccessibleClaim(c.var.db, c.var.user, claim.id));
  })
  .put('/:id/documents/:typeId', async (c) => {
    const { received } = await readBody(c, receivedSchema);
    const claim = findAccessibleClaim(c.var.db, c.var.user, readId(c));
    setDocumentReceived(c.var.db, c.var.user.id, claim.id, readId(c, 'typeId'), received);
    return respond(c, findAccessibleClaim(c.var.db, c.var.user, claim.id));
  })
  .delete('/:id/documents/:typeId', (c) => {
    const claim = findAccessibleClaim(c.var.db, c.var.user, readId(c));
    removeClaimDocument(c.var.db, c.var.user.id, claim.id, readId(c, 'typeId'));
    return respond(c, findAccessibleClaim(c.var.db, c.var.user, claim.id));
  })
  .put('/:id/inspection', async (c) => {
    const input = await readBody(c, inspectionSchema);
    return respond(c, setInspection(c.var.db, c.var.user, readId(c), input, readVersion(c)));
  })
  .put('/:id/release', async (c) => {
    const input = await readBody(c, releaseSchema);
    return respond(c, setRelease(c.var.db, c.var.user, readId(c), input, readVersion(c)));
  })
  .post('/', async (c) => {
    const schema = c.var.user.role === 'manager' ? managerCreateSchema : createSchema;
    const input = await readBody(c, schema);
    return respond(c, createClaim(c.var.db, c.var.user, input), 201);
  })
  .patch('/:id', async (c) => {
    const patch = await readBody(c, updateSchema);
    return respond(c, updateClaim(c.var.db, c.var.user, readId(c), patch, readVersion(c)));
  })
  .put('/:id/assignee', requireRole('manager'), async (c) => {
    const { assigneeId } = await readBody(c, assigneeSchema);
    return respond(c, assignClaim(c.var.db, c.var.user, readId(c), assigneeId, readVersion(c)));
  })
  .put('/:id/estimate', async (c) => {
    const input = await readBody(c, estimateSchema);
    return respond(c, setEstimate(c.var.db, c.var.user, readId(c), input, readVersion(c)));
  })
  .put('/:id/approval', async (c) => {
    const input = await readBody(c, approvalSchema);
    return respond(c, setApproval(c.var.db, c.var.user, readId(c), input, readVersion(c)));
  })
  .put('/:id/liability', async (c) => {
    const input = await readBody(c, liabilitySchema);
    return respond(c, setLiability(c.var.db, c.var.user, readId(c), input, readVersion(c)));
  })
  .put('/:id/parts', async (c) => {
    const input = await readBody(c, partsSchema);
    return respond(c, setParts(c.var.db, c.var.user, readId(c), input, readVersion(c)));
  })
  .post('/:id/repair-orders', async (c) => {
    const input = await readBody(c, repairOrderSchema);
    const claim = findAccessibleClaim(c.var.db, c.var.user, readId(c));
    saveRepairOrder(c.var.db, c.var.user.id, claim.id, input);
    return respond(c, findAccessibleClaim(c.var.db, c.var.user, claim.id), 201);
  })
  .put('/:id/repair-orders/:orderId', async (c) => {
    const input = await readBody(c, repairOrderSchema);
    const claim = findAccessibleClaim(c.var.db, c.var.user, readId(c));
    saveRepairOrder(c.var.db, c.var.user.id, claim.id, input, readId(c, 'orderId'), readVersion(c));
    return respond(c, findAccessibleClaim(c.var.db, c.var.user, claim.id));
  });
