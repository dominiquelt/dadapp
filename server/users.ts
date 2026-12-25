import { z } from 'zod';
import { diff, recordAudit } from './audit.ts';
import type { Db } from './db.ts';
import { ApiError, text } from './http.ts';
import { hashPassword, temporaryPassword } from './passwords.ts';

export type Role = 'manager' | 'advisor';

export type User = {
  id: number;
  email: string;
  fullName: string;
  role: Role;
  isActive: boolean;
  mustChangePassword: boolean;
  createdAt: string;
};

type UserRow = Omit<User, 'isActive' | 'mustChangePassword'> & {
  isActive: number;
  mustChangePassword: number;
};

// Never add password_hash here: these columns are sent to the browser.
const columns = `users.id, users.email, users.full_name AS fullName, users.role,
  users.is_active AS isActive, users.must_change_password AS mustChangePassword,
  users.created_at AS createdAt`;

const toUser = (row: UserRow): User => ({
  ...row,
  isActive: row.isActive === 1,
  mustChangePassword: row.mustChangePassword === 1,
});

export const emailSchema = text(200).toLowerCase().pipe(z.email('invalid_email'));
export const fullNameSchema = text(100);

export const createUserSchema = z.strictObject({
  email: emailSchema,
  fullName: fullNameSchema,
  role: z.enum(['manager', 'advisor']),
});
export const updateUserSchema = createUserSchema.extend({ isActive: z.boolean() }).partial();

export function findUser(db: Db, id: number): User | undefined {
  const row = db.prepare(`SELECT ${columns} FROM users WHERE id = ?`).get(id) as UserRow | undefined;
  return row && toUser(row);
}

export function findUserBySession(db: Db, tokenHash: string): User | undefined {
  const row = db
    .prepare(
      `SELECT ${columns} FROM sessions JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.is_active = 1`,
    )
    .get(tokenHash, new Date().toISOString()) as UserRow | undefined;
  return row && toUser(row);
}

function mustFindUser(db: Db, id: number): User {
  const user = findUser(db, id);
  if (!user) throw new ApiError(404, 'not_found');
  return user;
}

function assertEmailFree(db: Db, email: string, exceptId = 0) {
  if (db.prepare('SELECT 1 FROM users WHERE email = ? AND id <> ?').get(email, exceptId)) {
    throw new ApiError(409, 'validation_failed', { email: 'email_taken' });
  }
}

export function listUsers(db: Db): User[] {
  const rows = db
    .prepare(`SELECT ${columns} FROM users ORDER BY is_active DESC, full_name, id`)
    .all() as UserRow[];
  return rows.map(toUser);
}

/** Creates a user with a one-time password, returned once so it can be handed over. */
export async function createUser(
  db: Db,
  actorId: number | null,
  input: z.infer<typeof createUserSchema>,
) {
  const password = temporaryPassword();
  const hash = await hashPassword(password);
  const user = db
    .transaction(() => {
      assertEmailFree(db, input.email);
      const { lastInsertRowid } = db
        .prepare(
          'INSERT INTO users (email, full_name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(input.email, input.fullName, hash, input.role, new Date().toISOString());
      const entityId = Number(lastInsertRowid);
      recordAudit(db, { actorId, entityType: 'user', entityId, action: 'created' });
      return mustFindUser(db, entityId);
    })
    .immediate();
  return { user, temporaryPassword: password };
}

/** Replaces the password with a one-time one and signs the user out everywhere. */
export async function resetPassword(db: Db, actorId: number | null, id: number) {
  mustFindUser(db, id);
  const password = temporaryPassword();
  const hash = await hashPassword(password);
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(hash, id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    recordAudit(db, { actorId, entityType: 'user', entityId: id, action: 'password_reset' });
  }).immediate();
  return { temporaryPassword: password };
}

export function updateUser(
  db: Db,
  actor: User,
  id: number,
  patch: z.infer<typeof updateUserSchema>,
): User {
  return db
    .transaction(() => {
      const before = mustFindUser(db, id);
      const changes = diff<User>(before, patch);
      if (Object.keys(changes).length === 0) return before;
      const after = { ...before, ...patch };

      if (id === actor.id && (changes.role || changes.isActive)) {
        throw new ApiError(409, 'cannot_change_own_access');
      }
      // The check above does not cover two managers removing each other at the same moment.
      const losesManager =
        before.role === 'manager' && before.isActive && !(after.role === 'manager' && after.isActive);
      const otherManager = db
        .prepare(`SELECT 1 FROM users WHERE role = 'manager' AND is_active = 1 AND id <> ?`)
        .get(id);
      if (losesManager && !otherManager) throw new ApiError(409, 'last_manager');
      if (changes.email) assertEmailFree(db, after.email, id);

      db.prepare('UPDATE users SET email = ?, full_name = ?, role = ?, is_active = ? WHERE id = ?').run(
        after.email,
        after.fullName,
        after.role,
        after.isActive ? 1 : 0,
        id,
      );
      if (!after.isActive) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      recordAudit(db, { actorId: actor.id, entityType: 'user', entityId: id, action: 'updated', changes });
      return mustFindUser(db, id);
    })
    .immediate();
}
