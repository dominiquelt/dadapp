import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClaimView } from '../server/claims.ts';
import { countClaims, filterClaims, newSince, sortClaims, stageOf, urgencyOf } from '../web/overview.ts';

const now = Date.parse('2027-03-10T12:00:00.000Z');
const deadline = (dueAt: string, doneAt: string | null = null) => ({ dueAt, doneAt, holidaysMissing: false });

function claim(id: number, patch: Partial<ClaimView> = {}): ClaimView {
  return {
    id,
    version: 1,
    claimNumber: `PZU/${id}`,
    registrationNumber: `WX${id}`,
    make: 'Fiat',
    model: 'Panda',
    authorId: 1,
    authorName: 'Anna',
    assigneeId: 1,
    assigneeName: 'Anna',
    createdAt: '2027-03-09T09:00:00.000Z',
    estimateCreatedAt: null,
    estimateApprovedOn: null,
    approvalStatus: 'not_submitted',
    approvalNotes: '',
    liabilityStatus: 'not_requested',
    liabilityInquiryOn: null,
    liabilityAnsweredOn: null,
    partsStatus: 'not_ordered',
    partsOrderedOn: null,
    partsNotes: '',
    repairOrders: [],
    assessmentDeadline: deadline('2027-03-11T09:00:00.000Z'),
    approvalDeadline: null,
    inspectionDate: null,
    inspectionDone: false,
    releasedOn: null,
    totalNet: null,
    bodyworkHours: null,
    paintingHours: null,
    paintingMaterialsCost: null,
    partsCost: null,
    documents: { required: 0, received: 0, missing: [] },
    ...patch,
  };
}

const estimated = {
  estimateCreatedAt: '2027-03-02T09:00:00.000Z',
  assessmentDeadline: deadline('2027-03-03T09:00:00.000Z', '2027-03-02T09:00:00.000Z'),
};
const soon = claim(1, { documents: { required: 1, received: 1, missing: [] } });
const overdue = claim(2, {
  ...estimated,
  createdAt: '2027-03-01T09:00:00.000Z',
  approvalDeadline: deadline('2027-03-09T23:00:00.000Z'),
  assigneeId: 2,
  assigneeName: 'Łukasz',
  make: 'Škoda',
  model: 'Octavia',
  claimNumber: 'WARTA 10',
});
const approved = claim(3, {
  ...estimated,
  estimateApprovedOn: '2027-03-05',
  approvalStatus: 'approved',
  createdAt: '2027-03-01T10:00:00.000Z',
  approvalDeadline: deadline('2027-03-09T23:00:00.000Z', '2027-03-04T23:00:00.000Z'),
});
const open = claim(4, {
  assessmentDeadline: deadline('2027-03-15T09:00:00.000Z'),
  inspectionDone: true,
  documents: { required: 2, received: 1, missing: ['Dowód'] },
});
const claims = [soon, overdue, approved, open];
const ids = (list: ClaimView[]) => list.map(({ id }) => id);

test('counts follow the first outstanding step and its deadline', () => {
  assert.deepEqual(claims.map(stageOf), ['assessment', 'approval', 'approved', 'assessment']);
  assert.deepEqual(countClaims(claims, now), {
    total: 4, recent: 2, inspection: 3, documents: 1, assessment: 2, approval: 1, overdue: 1, soon: 1,
    refused: 0, liability: 0, partsToOrder: 1, partsAwaited: 0, orderMissing: 1,
  });
});

test('"new" means today and the six Warsaw days before it', () => {
  // 23:30 UTC is already the next day in Warsaw.
  assert.equal(newSince(Date.parse('2027-03-09T23:30:00.000Z')), '2027-03-04');
});

const found = (filters: Parameters<typeof filterClaims>[1]) => ids(filterClaims(claims, filters, now));

test('every filter narrows the list, and they combine', () => {
  assert.deepEqual(found({}), [1, 2, 3, 4]);
  assert.deepEqual(found({ numer: 'warta10' }), [2]);
  assert.deepEqual(found({ rejestracja: 'w x 3' }), [3]);
  assert.deepEqual(found({ pojazd: 'octavia škoda' }), [2]);
  assert.deepEqual(found({ doradca: '2' }), [2]);
  assert.deepEqual(found({ od: '2027-03-02' }), [1, 4]);
  assert.deepEqual(found({ do: '2027-03-01' }), [2, 3]);
  assert.deepEqual(found({ etap: 'ocena' }), [1, 4]);
  assert.deepEqual(found({ termin: 'po' }), [2]);
  assert.deepEqual(found({ termin: 'blisko' }), [1]);
  assert.deepEqual(found({ termin: 'w' }), [4]);
  assert.deepEqual(found({ etap: 'ocena', termin: 'po' }), []);
  assert.deepEqual(found({ ogledziny: 'czeka' }), [1, 2, 3]);
  assert.deepEqual(found({ ogledziny: 'wykonane' }), [4]);
  assert.deepEqual(found({ dokumenty: 'braki' }), [4]);
  assert.deepEqual(found({ dokumenty: 'komplet' }), [1]);
  assert.deepEqual(found({ dokumenty: 'niewybrane' }), [2, 3]);
  // A value typed into the address by hand matches nothing instead of being ignored.
  assert.deepEqual(found({ etap: 'xyz' }), []);
});

test('sorting puts the most urgent first and orders numbers naturally', () => {
  assert.deepEqual(ids(sortClaims(claims, 'termin')), [2, 1, 4, 3]);
  assert.deepEqual(ids(sortClaims(claims, 'najstarsze')), [2, 3, 4, 1]);
  assert.deepEqual(ids(sortClaims(claims, 'najnowsze')), [4, 1, 3, 2]);
  assert.deepEqual(ids(sortClaims([claim(10), claim(9)], 'rejestracja')), [9, 10]);
  assert.deepEqual(ids(sortClaims(claims, 'doradca')), [4, 3, 1, 2]);
  assert.deepEqual(ids(sortClaims(claims, 'etap')), [4, 1, 2, 3]);
});

test('closed claims are not counted or urgent, and lists show them only on request', () => {
  const closed = { ...overdue, id: 9, releasedOn: '2027-03-08' };
  const withClosed = [...claims, closed];
  assert.equal(stageOf(closed), 'closed');
  assert.equal(urgencyOf(closed, now), null);
  assert.deepEqual(countClaims(withClosed, now), countClaims(claims, now));
  assert.deepEqual(ids(filterClaims(withClosed, {}, now)), ids(claims));
  assert.deepEqual(ids(filterClaims(withClosed, { stan: 'zamkniete' }, now)), [9]);
  assert.equal(filterClaims(withClosed, { stan: 'wszystkie' }, now).length, 5);
  assert.deepEqual(filterClaims(withClosed, { stan: 'zamkniete', termin: 'po' }, now), []);
});
