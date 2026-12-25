import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deadlineState } from '../server/deadline-state.ts';
import { approvalDeadline, assessmentDeadline, loadCalendar } from '../server/deadlines.ts';
import { openDatabase } from '../server/db.ts';
import { fromWarsaw, toWarsaw } from '../server/warsaw.ts';

const calendar = loadCalendar(openDatabase(':memory:'));
const at = (local: string) => fromWarsaw(local.slice(0, 10), `${local.slice(11)}:00`);
const shown = (instant: string) => `${toWarsaw(instant).date} ${toWarsaw(instant).time.slice(0, 5)}`;
const assessment = (created: string) => shown(assessmentDeadline(calendar, at(created), null).dueAt);
const approval = (made: string) => shown(approvalDeadline(calendar, at(made), null).dueAt);
const approvedOn = (date: string) =>
  deadlineState(approvalDeadline(calendar, at('2027-01-11 09:00'), date));
const flagged = (created: string) => assessmentDeadline(calendar, at(created), null).holidaysMissing;

test('Warsaw time converts both ways, in winter and summer', () => {
  assert.equal(at('2027-01-15 12:00'), '2027-01-15T11:00:00.000Z');
  assert.equal(at('2027-07-15 12:00'), '2027-07-15T10:00:00.000Z');
  assert.equal(at('2027-03-29 00:00'), '2027-03-28T22:00:00.000Z');
  assert.equal(at('2027-10-31 00:00'), '2027-10-30T22:00:00.000Z');
});

test('48 hours count Saturdays and skip Sundays and holidays', () => {
  assert.equal(assessment('2027-01-11 09:30'), '2027-01-13 09:30', 'Monday');
  assert.equal(assessment('2027-01-15 09:30'), '2027-01-18 09:30', 'Friday counts Saturday');
  assert.equal(assessment('2027-01-16 09:30'), '2027-01-19 09:30', 'Saturday skips Sunday');
  assert.equal(assessment('2027-01-05 15:00'), '2027-01-08 15:00', 'Epiphany on Wednesday');
  // Over the change to summer time, with Easter Sunday and Monday.
  assert.equal(assessment('2027-03-27 10:00'), '2027-03-31 10:00');
});

test('a claim made on a non-working day has until the end of the second working day', () => {
  // Midnight starting the next day is the end of the day before.
  assert.equal(assessment('2027-01-17 14:00'), '2027-01-20 00:00', 'Sunday');
  assert.equal(assessment('2026-12-25 12:00'), '2026-12-30 00:00', 'Christmas, then a Sunday');
  assert.equal(assessment('2027-01-06 12:00'), '2027-01-09 00:00', 'Epiphany');
});

test('approval is due at the end of the seventh working day after the estimate', () => {
  assert.equal(approval('2027-01-11 09:00'), '2027-01-20 00:00');
  assert.equal(approval('2027-01-11 23:59'), '2027-01-20 00:00', 'the time of day is irrelevant');
  assert.equal(approval('2027-01-17 12:00'), '2027-01-26 00:00', 'made on a Sunday');
  // 28-31.12, 2.01, 4.01 and 5.01 are the seven counted days.
  assert.equal(approval('2026-12-23 12:00'), '2027-01-06 00:00', 'Christmas and New Year');

  assert.equal(approvedOn('2027-01-19'), 'done');
  assert.equal(approvedOn('2027-01-20'), 'done_late');
});

test('a year without holidays is flagged', () => {
  assert.equal(flagged('2035-06-01 10:00'), false);
  assert.equal(flagged('2035-12-31 10:00'), true, 'the count runs into 2036');
  assert.equal(flagged('2036-03-03 10:00'), true);
});

test('deadline states', () => {
  const dueAt = '2027-01-13T09:00:00.000Z';
  const state = (now: string, doneAt: string | null = null) =>
    deadlineState({ dueAt, doneAt }, Date.parse(now));
  assert.equal(state('2027-01-12T08:59:00.000Z'), 'open');
  assert.equal(state('2027-01-12T09:00:00.000Z'), 'soon');
  assert.equal(state('2027-01-13T09:00:00.000Z'), 'overdue');
  assert.equal(state('2027-02-01T00:00:00.000Z', '2027-01-13T08:59:00.000Z'), 'done');
  assert.equal(state('2027-02-01T00:00:00.000Z', dueAt), 'done_late');
});
