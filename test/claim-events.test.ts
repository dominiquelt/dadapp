import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toWarsaw } from '../server/warsaw.ts';
import { setup } from './helpers.ts';

const input = { claimNumber: 'PZU/1', registrationNumber: 'WX1', make: 'Fiat', model: 'Panda' };
const local = (instant: number) => {
  const { date, time } = toWarsaw(instant);
  return `${date}T${time.slice(0, 5)}`;
};
const today = () => toWarsaw(Date.now()).date;

async function office() {
  const base = setup();
  const manager = await base.signedIn('manager', 'Maria');
  const anna = await base.signedIn('advisor', 'Anna');
  const piotr = await base.signedIn('advisor', 'Piotr');
  const { data } = await anna.call('POST', '/api/claims', input);
  return { ...base, manager, anna, piotr, claim: data.claim, path: `/api/claims/${data.claim.id}` };
}

test('recording the estimate and approval completes both deadlines', async () => {
  const { anna, claim, path } = await office();
  assert.equal(claim.assessmentDeadline.doneAt, null);
  assert.equal(claim.approvalDeadline, null);

  const early = await anna.call('PUT', `${path}/approval`, { status: 'approved', approvedOn: today() });
  assert.equal(early.data.error.code, 'estimate_missing');

  const made = await anna.call('PUT', `${path}/estimate`, { createdAt: local(Date.now()) });
  assert.equal(made.status, 200);
  assert.ok(made.data.claim.assessmentDeadline.doneAt);
  assert.ok(made.data.claim.approvalDeadline.dueAt);

  const approved = await anna.call('PUT', `${path}/approval`, { status: 'approved', approvedOn: today() });
  assert.equal(approved.data.claim.estimateApprovedOn, today());
  assert.ok(approved.data.claim.approvalDeadline.doneAt);

  const blocked = await anna.call('PUT', `${path}/estimate`, { createdAt: null });
  assert.equal(blocked.data.error.code, 'approval_recorded');
  await anna.call('PUT', `${path}/approval`, { status: 'awaiting' });
  const removed = await anna.call('PUT', `${path}/estimate`, { createdAt: null });
  assert.equal(removed.data.claim.estimateCreatedAt, null);
  assert.equal(removed.data.claim.approvalDeadline, null);
});

test('impossible dates are rejected', async () => {
  const { anna, path } = await office();
  const estimate = async (createdAt: unknown) =>
    (await anna.call('PUT', `${path}/estimate`, { createdAt })).data.error.fields.createdAt;
  assert.equal(await estimate(local(Date.now() - 3_600_000)), 'before_claim');
  assert.equal(await estimate(local(Date.now() + 3_600_000)), 'in_future');
  assert.equal(await estimate('2027-02-30T10:00'), 'invalid_date');
  assert.equal(await estimate('2027-01-01T10:00:00Z'), 'invalid_date');
  assert.equal(await estimate(''), 'required');

  await anna.call('PUT', `${path}/estimate`, { createdAt: local(Date.now()) });
  const approval = async (approvedOn: string) =>
    (await anna.call('PUT', `${path}/approval`, { status: 'approved', approvedOn })).data.error.fields.approvedOn;
  assert.equal(await approval('2020-01-01'), 'before_estimate');
  assert.equal(await approval('2999-01-01'), 'in_future');
  assert.equal(await approval('01.01.2027'), 'invalid_date');
});

test('another advisor cannot record events or read the history', async () => {
  const { piotr, path } = await office();
  const hidden = [
    await piotr.call('PUT', `${path}/estimate`, { createdAt: local(Date.now()) }),
    await piotr.call('PUT', `${path}/approval`, { status: 'approved', approvedOn: today() }),
    await piotr.call('GET', `${path}/timeline`),
  ];
  assert.deepEqual(hidden.map(({ status }) => status), [404, 404, 404]);
});

test('the timeline lists what happened, by whom, with advisor names', async () => {
  const { manager, anna, piotr, path } = await office();
  const createdAt = local(Date.now());
  await anna.call('PUT', `${path}/estimate`, { createdAt });
  await anna.call('PUT', `${path}/estimate`, { createdAt });
  await manager.call('PUT', `${path}/assignee`, { assigneeId: piotr.id });
  const { entries } = (await piotr.call('GET', `${path}/timeline`)).data;
  assert.deepEqual(
    entries.map((entry: { action: string; actorName: string }) => [entry.action, entry.actorName]),
    [['created', 'Anna'], ['estimate', 'Anna'], ['assigned', 'Maria']],
    'saving the same time twice is not a change',
  );
  assert.deepEqual(entries[2].changes.assigneeId, { from: 'Anna', to: 'Piotr' });
});

test('only managers edit holidays, and deadlines follow the list', async () => {
  const { db, manager, anna } = await office();
  // A claim made on a known Monday; creation dates cannot be changed, so insert one.
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO claims (claim_number, registration_number, make, model, author_id, assignee_id,
         created_at) VALUES ('1', 'A', 'B', 'C', ?, ?, '2027-01-11T09:00:00.000Z')`,
    )
    .run(anna.id, anna.id);
  const due = async () =>
    (await anna.call('GET', `/api/claims/${lastInsertRowid}`)).data.claim.assessmentDeadline.dueAt;
  assert.equal(await due(), '2027-01-13T09:00:00.000Z');

  const day = { date: '2027-01-12', name: 'Dzień firmowy' };
  assert.equal((await anna.call('GET', '/api/holidays')).status, 403);
  assert.equal((await anna.call('POST', '/api/holidays', day)).status, 403);
  assert.equal((await anna.call('DELETE', '/api/holidays/2027-01-01')).status, 403);

  assert.equal((await manager.call('POST', '/api/holidays', day)).status, 201);
  assert.equal(await due(), '2027-01-14T09:00:00.000Z');
  const again = await manager.call('POST', '/api/holidays', day);
  assert.equal(again.data.error.fields.date, 'holiday_exists');
  assert.equal((await manager.call('DELETE', `/api/holidays/${day.date}`)).status, 200);
  assert.equal((await manager.call('DELETE', `/api/holidays/${day.date}`)).status, 404);
  assert.equal(await due(), '2027-01-13T09:00:00.000Z');

  const logged = db
    .prepare(`SELECT action FROM audit_log WHERE entity_type = 'holiday' AND entity_id = 20270112`)
    .pluck()
    .all();
  assert.deepEqual(logged, ['created', 'deleted']);

  // Only managers are warned that a year has no holidays listed.
  db.exec(`DELETE FROM holidays WHERE date LIKE '2027%'`);
  const flag = async (who: typeof anna) =>
    (await who.call('GET', `/api/claims/${lastInsertRowid}`)).data.claim.assessmentDeadline
      .holidaysMissing;
  assert.equal(await flag(manager), true);
  assert.equal(await flag(anna), false);
});
