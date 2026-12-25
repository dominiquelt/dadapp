import type { Db } from './db.ts';
import { addDays, fromWarsaw, toWarsaw } from './warsaw.ts';

// Deadlines count Monday to Saturday and skip Sundays and every date in the `holidays` table.

const assessmentDays = 2; // 48 hours
const approvalDays = 7;

export type Deadline = {
  /** The deadline is met by anything done before this instant. */
  dueAt: string;
  /** When the work was done, or null while it is outstanding. */
  doneAt: string | null;
  /** The count passed through a year that has no holidays listed, so it may be too early. */
  holidaysMissing: boolean;
};

export type Calendar = { holidays: Set<string>; years: Set<string> };

export function loadCalendar(db: Db): Calendar {
  const dates = db.prepare('SELECT date FROM holidays').pluck().all() as string[];
  return { holidays: new Set(dates), years: new Set(dates.map((date) => date.slice(0, 4))) };
}

/** Walks forward one day at a time, noting whether any year visited has no holidays listed. */
function counter(calendar: Calendar) {
  let holidaysMissing = false;
  const isWorking = (date: string) => {
    holidaysMissing ||= !calendar.years.has(date.slice(0, 4));
    return new Date(`${date}T00:00:00Z`).getUTCDay() !== 0 && !calendar.holidays.has(date);
  };
  const nextWorking = (date: string) => {
    let day = addDays(date, 1);
    while (!isWorking(day)) day = addDays(day, 1);
    return day;
  };
  return { isWorking, nextWorking, missing: () => holidaysMissing };
}

/**
 * 48 hours of working days from claim creation: the same clock time two working days later. A claim
 * created on a Sunday or holiday starts counting at midnight before the next working day.
 */
export function assessmentDeadline(
  calendar: Calendar,
  claimCreatedAt: string,
  doneAt: string | null,
): Deadline {
  const { date, time } = toWarsaw(claimCreatedAt);
  const count = counter(calendar);
  let dueAt: string;
  if (count.isWorking(date)) {
    let day = date;
    for (let i = 0; i < assessmentDays; i++) day = count.nextWorking(day);
    dueAt = fromWarsaw(day, time);
  } else {
    let day = count.nextWorking(date);
    for (let i = 1; i < assessmentDays; i++) day = count.nextWorking(day);
    dueAt = fromWarsaw(addDays(day, 1));
  }
  return { dueAt, doneAt, holidaysMissing: count.missing() };
}

/** The end of the seventh working day after the day the estimate was made. */
export function approvalDeadline(
  calendar: Calendar,
  estimateCreatedAt: string,
  approvedOn: string | null,
): Deadline {
  const count = counter(calendar);
  let day = toWarsaw(estimateCreatedAt).date;
  for (let i = 0; i < approvalDays; i++) day = count.nextWorking(day);
  return {
    dueAt: fromWarsaw(addDays(day, 1)),
    doneAt: approvedOn && fromWarsaw(approvedOn),
    holidaysMissing: count.missing(),
  };
}
