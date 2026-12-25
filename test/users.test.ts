import assert from 'node:assert/strict';
import { test } from 'node:test';
import { password, setup } from './helpers.ts';

test('advisors cannot use any user management route', async () => {
  const { signedIn } = setup();
  const manager = await signedIn('manager', 'Maria');
  const advisor = await signedIn('advisor', 'Anna');
  const attempts = [
    await advisor.call('GET', '/api/users'),
    await advisor.call('POST', '/api/users', { email: 'x@example.com', fullName: 'X', role: 'manager' }),
    await advisor.call('PATCH', `/api/users/${advisor.id}`, { role: 'manager' }),
    await advisor.call('POST', `/api/users/${manager.id}/reset-password`),
  ];
  for (const { status } of attempts) assert.equal(status, 403);
  assert.equal((await advisor.call('GET', '/api/me')).data.user.role, 'advisor');
});

test('a manager creates an advisor who can sign in with the one-time password', async () => {
  const { client, signedIn } = setup();
  const manager = await signedIn('manager', 'Maria');
  const created = await manager.call('POST', '/api/users', {
    email: 'Zofia@Example.com',
    fullName: 'Zofia Żółć',
    role: 'advisor',
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.user.email, 'zofia@example.com');
  const login = await client().call('POST', '/api/login', {
    email: 'zofia@example.com',
    password: created.data.temporaryPassword,
  });
  assert.equal(login.status, 200);

  const { users } = (await manager.call('GET', '/api/users')).data;
  assert.equal(users.length, 2);
  assert.ok(!JSON.stringify(users).includes('scrypt'));
});

test('invalid user data is rejected with a code per field', async () => {
  const { signedIn } = setup();
  const manager = await signedIn('manager', 'Maria');
  const create = (body: unknown) => manager.call('POST', '/api/users', body);
  assert.deepEqual((await create({ email: 'nope', fullName: ' ', role: 'admin' })).data.error.fields, {
    email: 'invalid_email',
    fullName: 'required',
    role: 'invalid',
  });
  const duplicate = await create({ email: 'MARIA@example.com', fullName: 'M', role: 'advisor' });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.error.fields.email, 'email_taken');
  assert.equal(
    (await create({ email: 'a@example.com', fullName: 'A', role: 'advisor', isActive: false })).status,
    400,
  );
  assert.equal((await manager.call('PATCH', '/api/users/999', { fullName: 'X' })).status, 404);
  assert.equal((await manager.call('PATCH', '/api/users/abc', { fullName: 'X' })).status, 404);
});

test('deactivation, role changes and password resets apply immediately', async () => {
  const { client, signedIn } = setup();
  const manager = await signedIn('manager', 'Maria');
  const advisor = await signedIn('advisor', 'Anna');
  const path = `/api/users/${advisor.id}`;

  await manager.call('PATCH', path, { role: 'manager' });
  assert.equal((await advisor.call('GET', '/api/users')).status, 200);
  await manager.call('PATCH', path, { role: 'advisor' });
  assert.equal((await advisor.call('GET', '/api/users')).status, 403);

  const reset = await manager.call('POST', `${path}/reset-password`);
  assert.equal((await advisor.call('GET', '/api/me')).status, 401);
  const oldLogin = await client().call('POST', '/api/login', { email: advisor.email, password });
  assert.equal(oldLogin.status, 401);
  const login = await advisor.call('POST', '/api/login', {
    email: advisor.email,
    password: reset.data.temporaryPassword,
  });
  assert.equal(login.data.user.mustChangePassword, true);

  await manager.call('PATCH', path, { isActive: false });
  assert.equal((await advisor.call('GET', '/api/me')).status, 401);
  await manager.call('PATCH', path, { isActive: true });
  assert.equal((await advisor.call('GET', '/api/me')).status, 401, 'old session stays ended');
});

test('there is always an active manager', async () => {
  const { db, signedIn } = setup();
  const maria = await signedIn('manager', 'Maria');
  const own = `/api/users/${maria.id}`;
  for (const patch of [{ role: 'advisor' }, { isActive: false }]) {
    const { status, data } = await maria.call('PATCH', own, patch);
    assert.equal(status, 409);
    assert.equal(data.error.code, 'cannot_change_own_access');
  }
  assert.equal((await maria.call('PATCH', own, { fullName: 'Maria Nowak', role: 'manager' })).status, 200);
  assert.equal((await maria.call('POST', `${own}/reset-password`)).status, 409);

  // Two managers removing each other at the same moment.
  const ewa = await signedIn('manager', 'Ewa');
  await Promise.all([
    maria.call('PATCH', `/api/users/${ewa.id}`, { isActive: false }),
    ewa.call('PATCH', own, { isActive: false }),
  ]);
  const { count } = db
    .prepare(`SELECT count(*) AS count FROM users WHERE role = 'manager' AND is_active = 1`)
    .get() as { count: number };
  assert.equal(count, 1);
});

test('user changes are audited with who, what and when', async () => {
  const { db, signedIn } = setup();
  const manager = await signedIn('manager', 'Maria');
  const advisor = await signedIn('advisor', 'Anna');
  await manager.call('PATCH', `/api/users/${advisor.id}`, { fullName: 'Anna Nowak', role: 'advisor' });
  const entry = db.prepare('SELECT * FROM audit_log ORDER BY id DESC').get() as Record<string, unknown>;
  assert.equal(entry.actor_id, manager.id);
  assert.equal(entry.entity_id, advisor.id);
  assert.equal(entry.action, 'updated');
  assert.deepEqual(JSON.parse(entry.changes as string), { fullName: { from: 'Anna', to: 'Anna Nowak' } });
  assert.ok(Math.abs(Date.parse(entry.created_at as string) - Date.now()) < 5000);
});
