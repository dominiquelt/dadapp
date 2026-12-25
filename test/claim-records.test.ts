import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toWarsaw } from '../server/warsaw.ts';
import { readAmount } from '../web/estimate.ts';
import { setup } from './helpers.ts';

const input = { claimNumber: 'PZU/1', registrationNumber: 'WX1', make: 'Fiat', model: 'Panda' };
const day = (offset = 0) => toWarsaw(Date.now() + offset * 86_400_000).date;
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
  const path = `/api/claims/${data.claim.id}`;
  const history = async () => (await anna.call('GET', `${path}/timeline`)).data.entries.slice(1);
  return { ...base, manager, anna, piotr, claim: data.claim, path, history };
}

test('the document list is managed by managers, without duplicates', async () => {
  const { manager, anna } = await office();
  assert.equal((await anna.call('GET', '/api/document-types')).status, 403);
  assert.equal((await anna.call('POST', '/api/document-types', { name: 'X' })).status, 403);
  assert.equal((await anna.call('PATCH', '/api/document-types/1', { isActive: false })).status, 403);

  assert.equal((await manager.call('POST', '/api/document-types', { name: '  Świadectwo  ' })).status, 201);
  const again = await manager.call('POST', '/api/document-types', { name: 'świadectwo' });
  assert.equal(again.data.error.fields.name, 'document_exists');
  const blank = await manager.call('POST', '/api/document-types', { name: '   ' });
  assert.equal(blank.data.error.fields.name, 'required');
  assert.equal((await manager.call('PATCH', '/api/document-types/99', { name: 'Y' })).status, 404);
  const renamed = await manager.call('PATCH', '/api/document-types/1', { name: 'ŚWIADECTWO' });
  assert.equal(renamed.data.documentTypes[0].name, 'ŚWIADECTWO');
});

test('each claim tracks which documents are received, missing or not applicable', async () => {
  const { manager, anna, claim, path, history } = await office();
  assert.deepEqual(claim.documents, { required: 0, received: 0, missing: [] });
  for (const name of ['A', 'B', 'C']) await manager.call('POST', '/api/document-types', { name });

  await anna.call('PUT', `${path}/documents/1`, { status: 'received' });
  const marked = await anna.call('PUT', `${path}/documents/2`, { status: 'not_applicable' });
  assert.deepEqual(marked.data.claim.documents, { required: 2, received: 1, missing: ['C'] });
  await anna.call('PUT', `${path}/documents/2`, { status: 'not_applicable' });
  assert.equal((await history()).length, 2, 'saving the same status is not a change');
  assert.equal((await anna.call('PUT', `${path}/documents/9`, { status: 'received' })).status, 404);
  assert.equal((await anna.call('PUT', `${path}/documents/1`, { status: 'x' })).status, 400);

  // Withdrawn documents stay where something was recorded, and keep their old name in the history.
  for (const id of [1, 3]) await manager.call('PATCH', `/api/document-types/${id}`, { isActive: false });
  await manager.call('PATCH', '/api/document-types/1', { name: 'A2' });
  const { documents } = (await anna.call('GET', `${path}/documents`)).data;
  assert.deepEqual(
    documents.map((item: { name: string; status: string }) => [item.name, item.status]),
    [['A2', 'received'], ['B', 'not_applicable']],
  );
  assert.equal((await anna.call('PUT', `${path}/documents/3`, { status: 'received' })).status, 404);
  assert.equal((await history())[0].changes.document.to, 'A');

  await anna.call('PUT', `${path}/documents/2`, { status: 'missing' });
  const list = (await manager.call('GET', '/api/claims')).data.claims;
  assert.deepEqual(list[0].documents, { required: 2, received: 1, missing: ['B'] });
});

test('the inspection has a date and can be marked done once it has happened', async () => {
  const { anna, claim, path, history } = await office();
  assert.equal(claim.inspectionDone, false);
  const put = (date: string | null, done: boolean) => anna.call('PUT', `${path}/inspection`, { date, done });

  assert.equal((await put(null, true)).data.error.fields.date, 'required');
  assert.equal((await put(day(1), true)).data.error.fields.date, 'in_future');
  assert.equal((await put('2027-02-30', false)).data.error.fields.date, 'invalid_date');
  assert.equal((await put(day(3), false)).data.claim.inspectionDate, day(3), 'a planned date');
  const done = await put(day(), true);
  assert.equal(done.data.claim.inspectionDone, true);
  await put(day(), true);
  const entries = await history();
  assert.deepEqual(entries.map((entry: { action: string }) => entry.action), ['inspection', 'inspection']);
  assert.deepEqual(entries[1].changes.inspectionDone, { from: false, to: true });
});

test('estimate values are stored exactly, changed one by one and removed with the estimate', async () => {
  const { anna, path, history } = await office();
  const createdAt = nowLocal();
  const put = (body: object) => anna.call('PUT', `${path}/estimate`, { createdAt, ...body });

  const made = await put({ totalNet: 12345.67, bodyworkHours: 2.5, paintingHours: 0, partsCost: null });
  assert.equal(made.status, 200);
  const { claim } = made.data;
  assert.deepEqual(
    [claim.totalNet, claim.bodyworkHours, claim.paintingHours, claim.paintingMaterialsCost, claim.partsCost],
    [12345.67, 2.5, 0, null, null],
  );

  const changed = await put({ partsCost: 0.29 });
  assert.equal(changed.data.claim.totalNet, 12345.67, 'omitted values are kept');
  assert.equal(changed.data.claim.partsCost, 0.29);
  assert.equal(changed.data.claim.estimateCreatedAt, claim.estimateCreatedAt);
  await put({ partsCost: 0.29 });
  const entries = await history();
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[1].changes, { partsCost: { from: null, to: 0.29 } });

  for (const [value, code] of [[-1, 'invalid_number'], [1.234, 'invalid_number'], ['12a', 'invalid_number'], [1e9, 'number_too_big']]) {
    assert.equal((await put({ totalNet: value })).data.error.fields.totalNet, code, String(value));
  }

  const removed = await anna.call('PUT', `${path}/estimate`, { createdAt: null, totalNet: 5 });
  assert.equal(removed.data.claim.estimateCreatedAt, null);
  assert.equal(removed.data.claim.totalNet, null);
  assert.equal(removed.data.claim.partsCost, null);
});

test('another advisor cannot see or change documents, inspection or estimate', async () => {
  const { db, manager, piotr, path } = await office();
  await manager.call('POST', '/api/document-types', { name: 'A' });
  const hidden = [
    await piotr.call('GET', `${path}/documents`),
    await piotr.call('PUT', `${path}/documents/1`, { status: 'received' }),
    await piotr.call('PUT', `${path}/inspection`, { date: day(), done: true }),
    await piotr.call('PUT', `${path}/estimate`, { createdAt: nowLocal(), totalNet: 1 }),
  ];
  assert.deepEqual(hidden.map(({ status }) => status), [404, 404, 404, 404]);
  assert.equal(db.prepare('SELECT count(*) FROM claim_documents').pluck().get(), 0);
});

test('amounts are read as they are typed in Poland', () => {
  assert.equal(readAmount('12 345,67'), 12345.67);
  assert.equal(readAmount('12\u00a0345.6'), 12345.6);
  assert.equal(readAmount('  '), null);
  // Anything unclear reaches the server as typed and is rejected there.
  assert.equal(readAmount('1.234,56'), '1.234,56');
  assert.equal(readAmount('-5'), '-5');
});
