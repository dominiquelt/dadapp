import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, toWarsaw } from '../server/warsaw.ts';
import { setup } from './helpers.ts';

const input = { claimNumber: 'PZU/1', registrationNumber: 'WX1', make: 'Fiat', model: 'Panda' };
const today = () => toWarsaw(Date.now()).date;

async function office() {
  const base = setup();
  const manager = await base.signedIn('manager', 'Maria');
  const anna = await base.signedIn('advisor', 'Anna');
  const piotr = await base.signedIn('advisor', 'Piotr');
  const { data } = await anna.call('POST', '/api/claims', input);
  return { ...base, manager, anna, piotr, claim: data.claim, path: `/api/claims/${data.claim.id}` };
}

test('handing the car back closes the claim, and it can be reopened', async () => {
  const { anna, manager, claim, path } = await office();
  assert.equal(claim.releasedOn, null);

  const closed = await anna.call('PUT', `${path}/release`, { releasedOn: today() });
  assert.equal(closed.status, 200);
  assert.equal(closed.data.claim.releasedOn, today());
  assert.equal((await manager.call('GET', '/api/claims')).data.claims[0].releasedOn, today());

  const reopened = await manager.call('PUT', `${path}/release`, { releasedOn: null });
  assert.equal(reopened.data.claim.releasedOn, null);

  const { entries } = (await anna.call('GET', `${path}/timeline`)).data;
  assert.deepEqual(
    // oxlint-disable-next-line typescript/no-explicit-any -- tests assert on arbitrary JSON
    entries.slice(1).map(({ action, actorName, changes }: any) => [action, actorName, changes.releasedOn]),
    [
      ['release', 'Anna', { from: null, to: today() }],
      ['release', 'Maria', { from: today(), to: null }],
    ],
  );
});

test('the release date must be a real day between the claim and today', async () => {
  const { anna, path } = await office();
  const error = async (releasedOn: unknown) =>
    (await anna.call('PUT', `${path}/release`, { releasedOn })).data.error.fields.releasedOn;
  assert.equal(await error(addDays(today(), -1)), 'release_before_claim');
  assert.equal(await error(addDays(today(), 1)), 'in_future');
  assert.equal(await error(''), 'required');
  assert.equal(await error('2027-02-30'), 'invalid_date');
  assert.equal((await anna.call('GET', path)).data.claim.releasedOn, null);
});

test('another advisor cannot close or reopen, and an outdated form is refused', async () => {
  const { anna, piotr, client, claim, path } = await office();
  const version = { 'X-Claim-Version': String(claim.version) };
  assert.equal((await piotr.call('PUT', `${path}/release`, { releasedOn: today() })).status, 404);
  assert.equal((await client().call('PUT', `${path}/release`, { releasedOn: today() })).status, 401);
  assert.equal((await anna.call('PUT', `${path}/release`, { releasedOn: today() }, version)).status, 200);
  const stale = await anna.call('PUT', `${path}/release`, { releasedOn: null }, version);
  assert.equal(stale.data.error.code, 'claim_changed');
});
