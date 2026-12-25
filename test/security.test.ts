import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../server/db.ts';
import { hashPassword } from '../server/passwords.ts';
import { toWarsaw } from '../server/warsaw.ts';
import { message } from '../web/messages.ts';
import { password, setup } from './helpers.ts';

const input = { claimNumber: 'PZU/1', registrationNumber: 'WX1', make: 'Fiat', model: 'Panda' };
const today = () => toWarsaw(Date.now()).date;
const nowLocal = () => {
  const { date, time } = toWarsaw(Date.now());
  return `${date}T${time.slice(0, 5)}`;
};

async function office() {
  const base = setup();
  const manager = await base.signedIn('manager', 'Maria');
  const anna = await base.signedIn('advisor', 'Anna');
  const piotr = await base.signedIn('advisor', 'Piotr');
  const { data } = await anna.call('POST', '/api/claims', input);
  return { ...base, manager, anna, piotr, claim: data.claim, path: `/api/claims/${data.claim.id}` };
}

const mode = (file: string) => statSync(file).mode & 0o777;
const order = () => ({ createdOn: today(), status: 'open' });

/**
 * Every route behind sign-in, with a valid body. `manager`: only managers. `claim`: only people who
 * may see the claim. `any`: everyone signed in, limited to their own data.
 */
const routes: [method: string, route: string, access: 'manager' | 'claim' | 'any', body?: () => object][] = [
  ['GET', '/api/me', 'any'],
  ['POST', '/api/logout', 'any'],
  ['POST', '/api/me/password', 'any', () => ({ currentPassword: password, newPassword: password })],
  ['GET', '/api/users', 'manager'],
  ['POST', '/api/users', 'manager', () => ({ email: 'x@example.com', fullName: 'X', role: 'manager' })],
  ['PATCH', '/api/users/:id', 'manager', () => ({ role: 'manager' })],
  ['POST', '/api/users/:id/reset-password', 'manager'],
  ['GET', '/api/holidays', 'manager'],
  ['POST', '/api/holidays', 'manager', () => ({ date: '2030-02-02', name: 'X' })],
  ['DELETE', '/api/holidays/:date', 'manager'],
  ['GET', '/api/document-types', 'manager'],
  ['POST', '/api/document-types', 'manager', () => ({ name: 'X' })],
  ['PATCH', '/api/document-types/:id', 'manager', () => ({ name: 'X' })],
  ['GET', '/api/claims', 'any'],
  ['POST', '/api/claims', 'any', () => input],
  ['GET', '/api/claims/:id', 'claim'],
  ['PATCH', '/api/claims/:id', 'claim', () => ({ make: 'X' })],
  ['PUT', '/api/claims/:id/assignee', 'manager', () => ({ assigneeId: 3 })],
  ['GET', '/api/claims/:id/timeline', 'claim'],
  ['GET', '/api/claims/:id/documents', 'claim'],
  ['POST', '/api/claims/:id/documents', 'claim', () => ({ name: 'X' })],
  ['PUT', '/api/claims/:id/documents/:typeId', 'claim', () => ({ received: true })],
  ['DELETE', '/api/claims/:id/documents/:typeId', 'claim'],
  ['PUT', '/api/claims/:id/inspection', 'claim', () => ({ date: today(), done: true })],
  ['PUT', '/api/claims/:id/estimate', 'claim', () => ({ createdAt: nowLocal() })],
  ['PUT', '/api/claims/:id/approval', 'claim', () => ({ status: 'awaiting' })],
  ['PUT', '/api/claims/:id/liability', 'claim', () => ({ status: 'inquiry_sent', inquiryOn: today(), answeredOn: null })],
  ['PUT', '/api/claims/:id/parts', 'claim', () => ({ status: 'ordered', orderedOn: today() })],
  ['PUT', '/api/claims/:id/release', 'claim', () => ({ releasedOn: today() })],
  ['POST', '/api/claims/:id/repair-orders', 'claim', order],
  ['PUT', '/api/claims/:id/repair-orders/:orderId', 'claim', order],
];

test('every route refuses anonymous users and other advisors, and changes nothing', async () => {
  const { app, db, client, manager, anna, piotr, path } = await office();
  const registered = app.routes
    .filter(({ method, path: route }) => method !== 'ALL' && route.startsWith('/api/'))
    .map(({ method, path: route }) => `${method} ${route}`);
  assert.deepEqual(
    [...new Set(registered)].toSorted(),
    ['POST /api/login', ...routes.map(([method, route]) => `${method} ${route}`)].toSorted(),
    'a new route must be added to the list above',
  );

  await anna.call('POST', `${path}/documents`, { name: 'Polisa' });
  await anna.call('POST', `${path}/repair-orders`, order());
  const history = () => db.prepare('SELECT count(*) FROM audit_log').pluck().get();
  const before = history();
  for (const [method, route, access, body] of routes) {
    const userId = route.startsWith('/api/users') ? manager.id : 1;
    const url = route.replace(':id', String(userId)).replace(':date', '2027-01-01').replace(/:\w+/, '1');
    const label = `${method} ${url}`;
    assert.equal((await client().call(method, url, body?.())).status, 401, label);
    if (access === 'any') continue;
    assert.equal((await piotr.call(method, url, body?.())).status, access === 'manager' ? 403 : 404, label);
  }
  assert.equal(history(), before);
});

test('access removed while a request is still being sent stops that request', async () => {
  const { app, manager, anna, path } = await office();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const send = (part: string) => writer.write(new TextEncoder().encode(part));
  void send('{"make":');
  const pending = app.request(
    new Request(`http://localhost${path}`, {
      method: 'PATCH',
      headers: { Host: 'localhost', Cookie: anna.session.cookie },
      body: readable,
      duplex: 'half',
    } as RequestInit),
  );
  await manager.call('PATCH', `/api/users/${anna.id}`, { isActive: false });
  await send('"Zmieniona"}');
  await writer.close();
  assert.equal((await pending).status, 401);
  assert.equal((await manager.call('GET', path)).data.claim.make, 'Fiat');
});

test('a form opened before someone else’s change cannot undo it', async () => {
  const { manager, anna, piotr, path } = await office();
  const load = async () => (await anna.call('GET', path)).data.claim;
  const save = (part: string, body: object, version: number, method = 'PUT') =>
    anna.call(method, `${path}${part}`, body, { 'X-Claim-Version': String(version) });
  await anna.call('PUT', `${path}/estimate`, { createdAt: nowLocal(), totalNet: 100 });
  await anna.call('POST', `${path}/repair-orders`, order());
  await anna.call('POST', `${path}/repair-orders`, order());

  const { version: old, repairOrders } = await load();
  const [first, second] = repairOrders;
  await manager.call('PUT', `${path}/approval`, { status: 'approved', approvedOn: today() });
  const stale = await save('/approval', { status: 'awaiting', notes: 'Telefon' }, old);
  assert.equal(stale.status, 409);
  assert.equal(stale.data.error.code, 'claim_changed');
  assert.equal((await load()).approvalStatus, 'approved');

  // Someone else working on another part of the claim is not in the way.
  assert.equal((await save('/parts', { status: 'ordered', orderedOn: today() }, old)).status, 200);
  assert.equal((await save('/parts', { status: 'not_ordered', orderedOn: null }, old)).status, 409);
  const denied = { status: 'denied', inquiryOn: null, answeredOn: today() };
  const later: [string, object, string?][] = [
    ['', { make: 'Opel' }, 'PATCH'],
    ['/inspection', { date: today(), done: true }],
    ['/liability', denied],
    ['/estimate', { createdAt: nowLocal(), totalNet: 200 }],
    [`/repair-orders/${first.id}`, { ...order(), status: 'completed' }],
  ];
  for (const [part, body, method] of later) {
    assert.equal((await save(part, body, old, method)).status, 200, part);
    assert.equal((await save(part, body, old, method)).status, 409, part);
    assert.equal((await save(part, body, (await load()).version, method)).status, 200, part);
  }
  const other = await save(`/repair-orders/${second.id}`, { ...order(), status: 'cancelled' }, old);
  assert.equal(other.status, 200, 'each repair order is separate');
  assert.equal(other.data.claim.version, (await load()).version);

  const assign = (version: number) =>
    manager.call('PUT', `${path}/assignee`, { assigneeId: piotr.id }, { 'X-Claim-Version': String(version) });
  assert.equal((await assign(old)).status, 200);
  assert.equal((await assign(old)).status, 409);
  assert.equal((await save('/parts', { status: 'ordered', orderedOn: today() }, -1)).status, 400);
});

test('a flood of sign-ins is turned away without locking anyone out', async () => {
  const { client, signedIn } = setup();
  const user = await signedIn('advisor', 'Anna');
  const signIn = (email: string, value: string) => client().call('POST', '/api/login', { email, password: value });
  const flood = Array.from({ length: 60 }, (_, i) => signIn(`x${i}@example.com`, 'wrong guess'));
  const mine = Array.from({ length: 12 }, () => signIn(user.email, 'wrong guess'));
  const statuses = (await Promise.all([...flood, ...mine])).map(({ status }) => status);
  assert.equal(new Set(statuses).size, 2);
  assert.ok(statuses.includes(401));
  assert.ok(statuses.slice(60).every((status) => status === 503), 'refused before the attempt is counted');
  assert.equal((await signIn(user.email, password)).status, 200);
  // Work for people who are already signed in waits its turn instead.
  const hashes = await Promise.all(Array.from({ length: 25 }, () => hashPassword(password)));
  assert.equal(new Set(hashes).size, 25);
});

test('only the server’s own account can read the database files, and saves reach the disk', () => {
  const directory = mkdtempSync(join(tmpdir(), 'dadapp-'));
  try {
    const path = join(directory, 'data', 'app.db');
    const db = openDatabase(path);
    assert.equal(db.pragma('synchronous', { simple: true }), 2);
    assert.equal(mode(join(directory, 'data')), 0o700);
    for (const file of [path, `${path}-wal`, `${path}-shm`]) assert.equal(mode(file), 0o600, file);
    db.close();
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test('the new error codes have Polish messages', () => {
  const unknown = message('no such code');
  for (const code of ['busy', 'claim_changed']) assert.notEqual(message(code), unknown);
});
