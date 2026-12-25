import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './helpers.ts';

const input = { claimNumber: 'PZU/2026/1', registrationNumber: 'wx 12345', make: 'Škoda', model: 'Octavia' };

async function office() {
  const base = setup();
  const manager = await base.signedIn('manager', 'Maria');
  const anna = await base.signedIn('advisor', 'Anna');
  const piotr = await base.signedIn('advisor', 'Piotr');
  const { data } = await anna.call('POST', '/api/claims', input);
  return { ...base, manager, anna, piotr, claim: data.claim, path: `/api/claims/${data.claim.id}` };
}

test('the server sets the id, author and creation date', async () => {
  const { anna, claim } = await office();
  assert.equal(claim.registrationNumber, 'WX12345');
  assert.equal(claim.authorId, anna.id);
  assert.equal(claim.assigneeId, anna.id);
  assert.ok(Math.abs(Date.parse(claim.createdAt) - Date.now()) < 5000);

  const forged = { authorId: 1, createdAt: '2020-01-01T00:00:00.000Z', id: 99, assigneeId: 1 };
  for (const [key, value] of Object.entries(forged)) {
    assert.equal((await anna.call('POST', '/api/claims', { ...input, [key]: value })).status, 400);
    assert.equal((await anna.call('PATCH', `/api/claims/${claim.id}`, { [key]: value })).status, 400);
  }
  const second = await anna.call('POST', '/api/claims', input);
  assert.equal(second.status, 201, 'the insurer number may repeat');
  assert.notEqual(second.data.claim.id, claim.id);
});

test('all four claim fields are required', async () => {
  const { anna } = await office();
  const { status, data } = await anna.call('POST', '/api/claims', { make: '  ', model: 5 });
  assert.equal(status, 400);
  assert.deepEqual(data.error.fields, {
    claimNumber: 'required',
    registrationNumber: 'required',
    make: 'required',
    model: 'required',
  });
});

test('an advisor cannot list, read, edit or assign another advisor’s claim', async () => {
  const { piotr, anna, path } = await office();
  assert.deepEqual((await piotr.call('GET', '/api/claims')).data.claims, []);
  assert.equal((await piotr.call('GET', '/api/claims?scope=all')).status, 403);
  assert.equal((await piotr.call('GET', '/api/claims?scope=other')).status, 400);
  assert.equal((await piotr.call('GET', path)).status, 404);
  assert.equal((await piotr.call('PATCH', path, { make: 'Fiat' })).status, 404);
  assert.equal((await piotr.call('PUT', `${path}/assignee`, { assigneeId: piotr.id })).status, 403);
  assert.equal((await anna.call('GET', path)).data.claim.make, 'Škoda');
});

test('managers see and edit every claim', async () => {
  const { db, manager, anna, path } = await office();
  assert.equal((await manager.call('GET', '/api/claims')).data.claims.length, 1);
  const edited = await manager.call('PATCH', path, { make: 'Fiat' });
  assert.equal(edited.data.claim.make, 'Fiat');
  assert.equal(edited.data.claim.authorId, anna.id, 'the author does not change');
  const { actor } = db.prepare('SELECT actor_id AS actor FROM audit_log ORDER BY id DESC').get() as {
    actor: number;
  };
  assert.equal(actor, manager.id);
});

test('a manager creates a claim and chooses the advisor now or later', async () => {
  const { manager, anna, piotr } = await office();
  const now = await manager.call('POST', '/api/claims', { ...input, assigneeId: piotr.id });
  assert.equal(now.status, 201);
  assert.equal(now.data.claim.authorId, manager.id);
  assert.equal((await piotr.call('GET', `/api/claims/${now.data.claim.id}`)).status, 200);
  assert.equal((await anna.call('GET', `/api/claims/${now.data.claim.id}`)).status, 404);

  const later = (await manager.call('POST', '/api/claims', input)).data.claim;
  assert.equal(later.assigneeId, manager.id);
  assert.equal((await anna.call('GET', `/api/claims/${later.id}`)).status, 404);
  await manager.call('PUT', `/api/claims/${later.id}/assignee`, { assigneeId: anna.id });
  assert.equal((await anna.call('GET', `/api/claims/${later.id}`)).status, 200);

  await manager.call('PATCH', `/api/users/${piotr.id}`, { isActive: false });
  for (const assigneeId of [piotr.id, 999]) {
    const { status, data } = await manager.call('POST', '/api/claims', { ...input, assigneeId });
    assert.equal(status, 400);
    assert.equal(data.error.fields.assigneeId, 'invalid_assignee');
  }
});

test('an assigned advisor gains access and the author keeps it', async () => {
  const { manager, anna, piotr, path } = await office();
  const assign = (assigneeId: number) => manager.call('PUT', `${path}/assignee`, { assigneeId });
  assert.equal((await assign(manager.id)).data.error.fields.assigneeId, 'invalid_assignee');
  assert.equal((await assign(999)).status, 400);
  assert.equal((await assign(piotr.id)).data.claim.assigneeName, 'Piotr');
  assert.equal((await piotr.call('PATCH', path, { make: 'Fiat' })).status, 200);
  assert.equal((await piotr.call('GET', '/api/claims')).data.claims.length, 1);
  assert.equal((await anna.call('GET', path)).data.claim.make, 'Fiat');

  await assign(anna.id);
  assert.equal((await piotr.call('GET', path)).status, 404);
});

test('claim changes are audited, and history cannot be rewritten', async () => {
  const { db, anna, claim, path } = await office();
  await anna.call('PATCH', path, { model: 'Fabia', make: 'Škoda' });
  await anna.call('PATCH', path, { model: 'Fabia' });
  const entries = db
    .prepare(`SELECT actor_id, action, changes FROM audit_log WHERE entity_type = 'claim' ORDER BY id`)
    .all() as { actor_id: number; action: string; changes: string }[];
  assert.deepEqual(
    entries.map(({ action }) => action),
    ['created', 'updated'],
    'an edit that changes nothing is not logged',
  );
  assert.equal(entries[1]!.actor_id, anna.id);
  assert.deepEqual(JSON.parse(entries[1]!.changes), { model: { from: 'Octavia', to: 'Fabia' } });

  assert.throws(() => db.exec('DELETE FROM audit_log'), /append-only/);
  assert.throws(() => db.exec(`UPDATE audit_log SET action = 'x'`), /append-only/);
  assert.throws(() => db.exec(`UPDATE claims SET created_at = 'x' WHERE id = ${claim.id}`), /immutable/);
  assert.throws(() => db.exec(`DELETE FROM users WHERE id = ${anna.id}`), /FOREIGN KEY/);
  assert.throws(() => db.exec(`UPDATE users SET role = 'admin'`), /CHECK/);
});
