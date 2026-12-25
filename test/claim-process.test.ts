import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import type { ClaimView } from '../server/claims.ts';
import { openDatabase } from '../server/db.ts';
import { toWarsaw } from '../server/warsaw.ts';
import { filterClaims } from '../web/overview.ts';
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
  const estimate = () => anna.call('PUT', `${path}/estimate`, { createdAt: nowLocal() });
  return { ...base, manager, anna, piotr, claim: data.claim as ClaimView, path, history, estimate };
}

test('a new claim has nothing sent, ordered or written up', async () => {
  const { claim } = await office();
  assert.deepEqual(
    [claim.approvalStatus, claim.liabilityStatus, claim.partsStatus, claim.repairOrders],
    ['not_submitted', 'not_requested', 'not_ordered', []],
  );
});

test('approval statuses need an estimate, and only approval has a date', async () => {
  const { anna, path, history, estimate } = await office();
  const put = (body: object) => anna.call('PUT', `${path}/approval`, body);

  assert.equal((await put({ status: 'awaiting' })).data.error.code, 'estimate_missing');
  assert.equal((await put({ status: 'not_submitted', notes: 'czekamy' })).status, 200);
  await estimate();
  assert.equal((await put({ status: 'approved' })).data.error.fields.approvedOn, 'required');
  assert.equal((await put({ status: 'nope' })).status, 400);

  const rejected = (await put({ status: 'rejected', approvedOn: day(), notes: 'Za drogo' })).data.claim;
  assert.deepEqual([rejected.approvalStatus, rejected.estimateApprovedOn], ['rejected', null]);
  assert.equal(rejected.approvalDeadline.doneAt, null, 'the deadline keeps running');
  const approved = (await put({ status: 'approved', approvedOn: day() })).data.claim;
  assert.equal(approved.approvalStatus, 'approved');
  assert.equal(approved.approvalNotes, 'Za drogo', 'omitted notes are kept');
  await put({ status: 'approved', approvedOn: day() });
  const back = (await put({ status: 'needs_correction', notes: '' })).data.claim;
  assert.deepEqual([back.approvalStatus, back.estimateApprovedOn, back.approvalNotes], ['needs_correction', null, '']);

  const entries = await history();
  assert.equal(entries.length, 5);
  assert.deepEqual(entries[3].changes.approvalStatus, { from: 'rejected', to: 'approved' });

  const removed = (await anna.call('PUT', `${path}/estimate`, { createdAt: null })).data.claim;
  assert.equal(removed.approvalStatus, 'not_submitted');
});

test('liability is tracked separately from approval, with a date for each event', async () => {
  const { anna, path, history, estimate } = await office();
  await estimate();
  const approved = await anna.call('PUT', `${path}/approval`, { status: 'approved', approvedOn: day() });
  assert.equal(approved.data.claim.liabilityStatus, 'not_requested');
  const put = (status: string, inquiryOn: string | null, answeredOn: string | null) =>
    anna.call('PUT', `${path}/liability`, { status, inquiryOn, answeredOn });
  const fields = async (...args: Parameters<typeof put>) => (await put(...args)).data.error.fields;

  assert.deepEqual(await fields('inquiry_sent', null, null), { inquiryOn: 'required' });
  assert.deepEqual(await fields('inquiry_sent', day(1), null), { inquiryOn: 'in_future' });
  assert.deepEqual(await fields('confirmed', day(-2), null), { answeredOn: 'required' });
  assert.deepEqual(await fields('confirmed', day(-2), day(-3)), { answeredOn: 'before_inquiry' });
  assert.deepEqual(await fields('denied', null, day(1)), { answeredOn: 'in_future' });

  const sent = (await put('awaiting', day(-2), day())).data.claim;
  assert.deepEqual([sent.liabilityInquiryOn, sent.liabilityAnsweredOn], [day(-2), null]);
  const confirmed = (await put('confirmed', day(-2), day())).data.claim;
  assert.equal(confirmed.liabilityAnsweredOn, day());
  await put('confirmed', day(-2), day());
  const reset = (await put('not_requested', day(-2), day())).data.claim;
  assert.deepEqual([reset.liabilityInquiryOn, reset.liabilityAnsweredOn], [null, null]);
  assert.equal(reset.approvalStatus, 'approved');
  assert.deepEqual(
    (await history()).map((entry: { action: string }) => entry.action),
    ['estimate', 'approval', 'liability', 'liability', 'liability'],
  );
});

test('a parts order has a date, a status and notes', async () => {
  const { anna, path, history } = await office();
  const put = (body: object) => anna.call('PUT', `${path}/parts`, body);
  assert.equal((await put({ status: 'ordered', orderedOn: null })).data.error.fields.orderedOn, 'required');
  assert.equal((await put({ status: 'ordered', orderedOn: day(1) })).data.error.fields.orderedOn, 'in_future');
  const long = await put({ status: 'ordered', orderedOn: day(), notes: 'x'.repeat(2001) });
  assert.equal(long.data.error.fields.notes, 'too_long');

  await put({ status: 'ordered', orderedOn: day(-1), notes: ' zderzak ' });
  const partial = (await put({ status: 'partially_received', orderedOn: day(-1) })).data.claim;
  assert.deepEqual([partial.partsStatus, partial.partsOrderedOn, partial.partsNotes], ['partially_received', day(-1), 'zderzak']);
  const reset = (await put({ status: 'not_ordered', orderedOn: day() })).data.claim;
  assert.equal(reset.partsOrderedOn, null);
  assert.equal((await history()).length, 3);
});

test('a claim can have several repair orders, each changed on its own', async () => {
  const { anna, path, history } = await office();
  const body = { createdOn: day(), status: 'open', notes: 'lakier' };
  const bad = await anna.call('POST', `${path}/repair-orders`, { ...body, createdOn: day(1) });
  assert.equal(bad.data.error.fields.createdOn, 'in_future');

  const made = await anna.call('POST', `${path}/repair-orders`, body);
  assert.equal(made.status, 201);
  await anna.call('POST', `${path}/repair-orders`, { createdOn: day(-1), status: 'completed' });
  const [first, second] = made.data.claim.repairOrders;
  assert.equal(second, undefined);
  const changed = await anna.call('PUT', `${path}/repair-orders/${first.id}`, { createdOn: day(), status: 'cancelled' });
  assert.deepEqual(
    changed.data.claim.repairOrders.map((order: { status: string; notes: string }) => [order.status, order.notes]),
    [['completed', ''], ['cancelled', 'lakier']],
  );
  await anna.call('PUT', `${path}/repair-orders/${first.id}`, { createdOn: day(), status: 'cancelled' });
  assert.equal((await anna.call('PUT', `${path}/repair-orders/999`, body)).status, 404);
  const entries = await history();
  assert.equal(entries.length, 3);
  assert.deepEqual(entries[2].changes, {
    repairOrder: { from: first.id, to: first.id },
    repairOrderStatus: { from: 'open', to: 'cancelled' },
  });
});

test('another advisor cannot change the later steps, and an order belongs to its claim', async () => {
  const { db, anna, piotr, path, estimate } = await office();
  await estimate();
  const order = { createdOn: day(), status: 'open' };
  const mine = (await anna.call('POST', `${path}/repair-orders`, order)).data.claim.repairOrders[0];
  const hidden = [
    await piotr.call('PUT', `${path}/approval`, { status: 'awaiting' }),
    await piotr.call('PUT', `${path}/liability`, { status: 'inquiry_sent', inquiryOn: day(), answeredOn: null }),
    await piotr.call('PUT', `${path}/parts`, { status: 'ordered', orderedOn: day() }),
    await piotr.call('POST', `${path}/repair-orders`, order),
    await piotr.call('PUT', `${path}/repair-orders/${mine.id}`, order),
  ];
  assert.deepEqual(hidden.map(({ status }) => status), [404, 404, 404, 404, 404]);
  const other = (await piotr.call('POST', '/api/claims', input)).data.claim;
  const stolen = await piotr.call('PUT', `/api/claims/${other.id}/repair-orders/${mine.id}`, order);
  assert.equal(stolen.status, 404);
  assert.equal(db.prepare('SELECT count(*) FROM repair_orders').pluck().get(), 1);
});

test('the filters find claims by the state of each later step', async () => {
  const { anna, path, claim, estimate } = await office();
  const load = async () => (await anna.call('GET', path)).data.claim as ClaimView;
  const found = async (filters: Parameters<typeof filterClaims>[1]) =>
    filterClaims([await load()], filters, Date.now()).length === 1;

  assert.equal(claim.repairOrders.length, 0);
  assert.equal(await found({ zatwierdzenie: 'brak' }), false, 'nothing to send before an estimate');
  assert.equal(await found({ czesci: 'niezamowione' }), true);
  assert.equal(await found({ czesci: 'do-zamowienia' }), false);
  assert.equal(await found({ zlecenie: 'do-wystawienia' }), false);
  await estimate();
  await anna.call('PUT', `${path}/approval`, { status: 'approved', approvedOn: day() });
  assert.equal(await found({ czesci: 'do-zamowienia', zlecenie: 'do-wystawienia' }), true);
  await anna.call('PUT', `${path}/parts`, { status: 'ordered', orderedOn: day() });
  await anna.call('POST', `${path}/repair-orders`, { createdOn: day(), status: 'cancelled' });
  assert.equal(await found({ czesci: 'w-drodze', zlecenie: 'brak' }), true);
  assert.equal(await found({ odpowiedzialnosc: 'bez-odpowiedzi' }), false);
  assert.equal(await found({ odpowiedzialnosc: 'constructor' }), false);
});

test('upgrading a database keeps existing approvals and starts the new steps empty', () => {
  const folder = mkdtempSync(join(tmpdir(), 'dadapp-'));
  const file = join(folder, 'old.db');
  const migrations = join(import.meta.dirname, '../server/migrations');
  const old = new Database(file);
  for (const name of readdirSync(migrations).toSorted().slice(0, 4)) {
    old.exec(readFileSync(join(migrations, name), 'utf8'));
  }
  old.pragma('user_version = 4');
  old.exec(`
    INSERT INTO users (email, full_name, password_hash, role, created_at)
      VALUES ('a@example.com', 'Anna', 'x', 'advisor', '2026-01-02T10:00:00.000Z');
    INSERT INTO claims (claim_number, registration_number, make, model, author_id, assignee_id,
        created_at, estimate_created_at, estimate_approved_on)
      VALUES ('1', 'WX1', 'Fiat', 'Panda', 1, 1,
        '2026-01-02T10:00:00.000Z', '2026-01-02T11:00:00.000Z', '2026-01-05');
  `);
  old.close();

  const db = openDatabase(file);
  assert.deepEqual(
    db
      .prepare(
        'SELECT estimate_approved_on, approval_status, liability_status, parts_status FROM claims',
      )
      .get(),
    {
      estimate_approved_on: '2026-01-05',
      approval_status: 'not_submitted',
      liability_status: 'not_requested',
      parts_status: 'not_ordered',
    },
  );
  db.close();
  rmSync(folder, { recursive: true });
});
