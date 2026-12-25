import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLoginThrottle } from '../server/login-throttle.ts';
import { createUser } from '../server/users.ts';
import { password, setup } from './helpers.ts';

test('every API route except login rejects anonymous requests', async () => {
  const { client } = setup();
  const routes: [string, string][] = [
    ['GET', '/api/me'],
    ['POST', '/api/me/password'],
    ['POST', '/api/logout'],
    ['GET', '/api/users'],
    ['POST', '/api/users'],
    ['PATCH', '/api/users/1'],
    ['POST', '/api/users/1/reset-password'],
    ['GET', '/api/claims'],
    ['POST', '/api/claims'],
    ['GET', '/api/claims/1'],
    ['PATCH', '/api/claims/1'],
    ['PUT', '/api/claims/1/assignee'],
    ['GET', '/api/does-not-exist'],
  ];
  for (const [method, path] of routes) {
    const { status } = await client().call(method, path, method === 'GET' ? undefined : {});
    assert.equal(status, 401, `${method} ${path}`);
  }
});

test('login gives the same answer for unknown, wrong-password and deactivated accounts', async () => {
  const { db, client, signedIn } = setup();
  const user = await signedIn('advisor', 'Anna');
  const attempt = (email: string, value: string) =>
    client().call('POST', '/api/login', { email, password: value });

  const wrong = await attempt(user.email, 'not the password');
  const unknown = await attempt('nobody@example.com', password);
  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(user.id);
  const inactive = await attempt(user.email, password);
  for (const result of [wrong, unknown, inactive]) {
    assert.equal(result.status, 401);
    assert.deepEqual(result.data, { error: { code: 'invalid_credentials', fields: {} } });
  }
});

test('login ignores email case, and never returns or stores the password', async () => {
  const { db, client, signedIn } = setup();
  await signedIn('manager', 'Anna');
  const { status, data } = await client().call('POST', '/api/login', {
    email: ' ANNA@Example.com ',
    password,
  });
  assert.equal(status, 200);
  assert.ok(!JSON.stringify(data).includes('scrypt'));
  const row = db.prepare('SELECT password_hash AS hash FROM users').get() as { hash: string };
  assert.match(row.hash, /^scrypt\$/);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM audit_log').all()).includes('scrypt'));
});

test('a one-time password only allows choosing a new password', async () => {
  const { db, client } = setup();
  const { temporaryPassword } = await createUser(db, null, {
    email: 'new@example.com',
    fullName: 'New',
    role: 'manager',
  });
  const { call } = client();
  await call('POST', '/api/login', { email: 'new@example.com', password: temporaryPassword });
  assert.equal((await call('GET', '/api/me')).data.user.mustChangePassword, true);
  for (const path of ['/api/users', '/api/claims']) {
    const blocked = await call('GET', path);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.error.code, 'password_change_required');
  }
  const change = (currentPassword: string, newPassword: string) =>
    call('POST', '/api/me/password', { currentPassword, newPassword });
  assert.equal((await change('wrong', password)).data.error.fields.currentPassword, 'wrong_password');
  assert.equal(
    (await change(temporaryPassword, 'short')).data.error.fields.newPassword,
    'password_too_short',
  );
  assert.equal(
    (await change(temporaryPassword, temporaryPassword)).data.error.fields.newPassword,
    'password_unchanged',
  );
  assert.equal((await change(temporaryPassword, password)).status, 200);
  assert.equal((await call('GET', '/api/users')).status, 200);
});

test('changing the password ends other sessions, and logout ends the current one', async () => {
  const { client, signedIn } = setup();
  const user = await signedIn('advisor', 'Anna');
  const other = client();
  await other.call('POST', '/api/login', { email: user.email, password });
  await user.call('POST', '/api/me/password', {
    currentPassword: password,
    newPassword: 'another long password',
  });
  assert.equal((await other.call('GET', '/api/me')).status, 401);
  assert.equal((await user.call('GET', '/api/me')).status, 200);

  const stolenCookie = user.session.cookie;
  assert.equal((await user.call('POST', '/api/logout')).status, 200);
  user.session.cookie = stolenCookie;
  assert.equal((await user.call('GET', '/api/me')).status, 401);
});

test('expired sessions are rejected', async () => {
  const { db, signedIn } = setup();
  const user = await signedIn('advisor', 'Anna');
  db.prepare('UPDATE sessions SET expires_at = ?').run(new Date(Date.now() - 1).toISOString());
  assert.equal((await user.call('GET', '/api/me')).status, 401);
});

test('password guessing is limited, including parallel guesses', async () => {
  const { client, signedIn } = setup();
  const user = await signedIn('advisor', 'Anna');
  const guesses = await Promise.all(
    Array.from({ length: 12 }, () =>
      client().call('POST', '/api/login', { email: user.email, password: 'wrong guess' }),
    ),
  );
  assert.equal(guesses.filter(({ status }) => status === 401).length, 10);
  assert.equal(guesses.filter(({ status }) => status === 429).length, 2);

  let now = 0;
  const throttle = createLoginThrottle(() => now);
  for (let i = 0; i < 10; i += 1) assert.equal(throttle.attempt('a'), true);
  assert.equal(throttle.attempt('a'), false);
  assert.equal(throttle.attempt('b'), true);
  now = 15 * 60_000;
  assert.equal(throttle.attempt('a'), true);
});

test('cookies are HttpOnly, and HTTPS-only outside localhost', async () => {
  const { app, signedIn } = setup();
  const user = await signedIn('advisor', 'Anna');
  const login = async (origin: string) => {
    const response = await app.request(`${origin}/api/login`, {
      method: 'POST',
      headers: { Host: new URL(origin).host, Origin: origin },
      body: JSON.stringify({ email: user.email, password }),
    });
    return response.headers.get('Set-Cookie') ?? '';
  };
  const remote = await login('https://szkody.example.com');
  assert.match(remote, /^__Host-session=/);
  assert.match(remote, /; Secure/);
  assert.match(remote, /; HttpOnly/);
  assert.match(remote, /; SameSite=Lax/);
  assert.match(await login('http://localhost:3000'), /^session=/);
});

test('cross-site, malformed and oversized requests are rejected', async () => {
  const { app, signedIn } = setup();
  const user = await signedIn('advisor', 'Anna');
  for (const origin of ['https://evil.example', 'null']) {
    const { status, data } = await user.call('POST', '/api/logout', {}, { Origin: origin });
    assert.equal(status, 403);
    assert.equal(data.error.code, 'cross_origin');
  }
  assert.equal((await user.call('GET', '/api/me')).status, 200);

  const malformed = await app.request('/api/login', { method: 'POST', body: '{' });
  assert.equal(malformed.status, 400);
  const huge = await user.call('POST', '/api/claims', { make: 'x'.repeat(200_000) });
  assert.equal(huge.status, 413);
});
