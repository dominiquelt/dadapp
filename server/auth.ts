import { createHash, randomBytes } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { recordAudit } from './audit.ts';
import type { Db } from './db.ts';
import { ApiError, type AppEnv, readBody } from './http.ts';
import { createLoginThrottle } from './login-throttle.ts';
import {
  hashPassword,
  newPasswordSchema,
  passwordsBusy,
  temporaryPassword,
  verifyPassword,
} from './passwords.ts';
import { findUser, findUserBySession, type Role } from './users.ts';

const sessionHours = 12;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Cookies are HTTPS-only everywhere except on localhost. If a proxy rewrites the Host header to
 * localhost, the same-origin check rejects sign-in, so this cannot silently weaken production.
 */
function cookieSettings(c: Context) {
  const { hostname } = new URL(c.req.url);
  const secure = hostname !== 'localhost' && hostname !== '127.0.0.1';
  return {
    name: secure ? '__Host-session' : 'session',
    options: { path: '/', httpOnly: true, sameSite: 'Lax', secure } as const,
  };
}

function startSession(c: Context<AppEnv>, userId: number) {
  const { db } = c.var;
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date(now).toISOString());
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    hashToken(token),
    userId,
    new Date(now + sessionHours * 3_600_000).toISOString(),
  );
  const { name, options } = cookieSettings(c);
  setCookie(c, name, token, { ...options, maxAge: sessionHours * 3600 });
}

/** The user and role are re-read on every request, so access changes apply immediately. */
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  const token = getCookie(c, cookieSettings(c).name);
  const user = token && findUserBySession(c.var.db, hashToken(token));
  if (!user) throw new ApiError(401, 'unauthenticated');
  c.set('user', user);
  await next();
});

/** A one-time password only grants access to choosing a new one. */
export const requireOwnPassword = createMiddleware<AppEnv>(async (c, next) => {
  if (c.var.user.mustChangePassword) throw new ApiError(403, 'password_change_required');
  await next();
});

export const requireRole = (role: Role) =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (c.var.user.role !== role) throw new ApiError(403, 'forbidden');
    await next();
  });

const loginSchema = z.strictObject({
  email: z.string({ error: 'required' }).trim().min(1, 'required').max(200, 'too_long').toLowerCase(),
  password: z.string({ error: 'required' }).min(1, 'required').max(200, 'too_long'),
});

const passwordSchema = z.strictObject({
  currentPassword: z.string({ error: 'required' }).min(1, 'required').max(200, 'too_long'),
  newPassword: newPasswordSchema,
});

type Credentials = { id: number; passwordHash: string; isActive: number };

const findCredentials = (db: Db, email: string) =>
  db
    .prepare('SELECT id, password_hash AS passwordHash, is_active AS isActive FROM users WHERE email = ?')
    .get(email) as Credentials | undefined;

export function createAuthRoutes() {
  const throttle = createLoginThrottle();
  // Verified when the email is unknown, so response time does not reveal which accounts exist.
  const decoyHash = hashPassword(temporaryPassword());

  const publicRoutes = new Hono<AppEnv>().post('/login', async (c) => {
    const { db } = c.var;
    const { email, password } = await readBody(c, loginSchema);
    // Awaited first, so that nothing can slip in between the check for free capacity and its use.
    const decoy = await decoyHash;
    // Before the attempt is counted, so that a flood does not also lock people out.
    if (passwordsBusy()) throw new ApiError(503, 'busy');
    if (!throttle.attempt(email)) throw new ApiError(429, 'too_many_attempts');

    const found = findCredentials(db, email);
    const matches = await verifyPassword(password, found?.passwordHash ?? decoy);
    // Re-read: the account may have been deactivated or reset while the hash was computed.
    const current = findCredentials(db, email);
    if (!found || !matches || !current?.isActive || current.passwordHash !== found.passwordHash) {
      throw new ApiError(401, 'invalid_credentials');
    }
    throttle.clear(email);
    startSession(c, found.id);
    return c.json({ user: findUser(db, found.id) });
  });

  const sessionRoutes = new Hono<AppEnv>()
    .get('/me', (c) => c.json({ user: c.var.user }))
    .post('/logout', (c) => {
      const { name, options } = cookieSettings(c);
      const token = getCookie(c, name);
      if (token) c.var.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
      deleteCookie(c, name, options);
      return c.json({ ok: true });
    })
    .post('/me/password', async (c) => {
      const { db, user } = c.var;
      const { currentPassword, newPassword } = await readBody(c, passwordSchema);
      if (!throttle.attempt(user.email)) throw new ApiError(429, 'too_many_attempts');
      const found = findCredentials(db, user.email);
      if (!found || !(await verifyPassword(currentPassword, found.passwordHash))) {
        throw new ApiError(400, 'validation_failed', { currentPassword: 'wrong_password' });
      }
      throttle.clear(user.email);
      if (newPassword === currentPassword) {
        throw new ApiError(400, 'validation_failed', { newPassword: 'password_unchanged' });
      }
      const hash = await hashPassword(newPassword);
      db.transaction(() => {
        const { changes } = db
          .prepare(
            `UPDATE users SET password_hash = ?, must_change_password = 0
             WHERE id = ? AND password_hash = ? AND is_active = 1`,
          )
          .run(hash, user.id, found.passwordHash);
        if (changes === 0) throw new ApiError(401, 'unauthenticated');
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
        recordAudit(db, {
          actorId: user.id,
          entityType: 'user',
          entityId: user.id,
          action: 'password_changed',
        });
        startSession(c, user.id);
      }).immediate();
      return c.json({ user: findUser(db, user.id) });
    });

  return { publicRoutes, sessionRoutes };
}
