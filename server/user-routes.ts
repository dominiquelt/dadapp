import { Hono } from 'hono';
import { requireRole } from './auth.ts';
import { ApiError, type AppEnv, readBody, readId } from './http.ts';
import {
  createUser,
  createUserSchema,
  listUsers,
  resetPassword,
  updateUser,
  updateUserSchema,
} from './users.ts';

export const userRoutes = new Hono<AppEnv>()
  .use(requireRole('manager'))
  .get('/', (c) => c.json({ users: listUsers(c.var.db) }))
  .post('/', async (c) => {
    const input = await readBody(c, createUserSchema);
    return c.json(await createUser(c.var.db, c.var.user.id, input), 201);
  })
  .patch('/:id', async (c) => {
    const patch = await readBody(c, updateUserSchema);
    return c.json({ user: updateUser(c.var.db, c.var.user, readId(c), patch) });
  })
  .post('/:id/reset-password', async (c) => {
    const id = readId(c);
    if (id === c.var.user.id) throw new ApiError(409, 'cannot_reset_own_password');
    return c.json(await resetPassword(c.var.db, c.var.user.id, id));
  });
