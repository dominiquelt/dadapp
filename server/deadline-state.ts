// No Node imports: the web app uses this too, so the state stays correct while a page is open.

export type DeadlineState = 'open' | 'soon' | 'overdue' | 'done' | 'done_late';

/** Outstanding work is highlighted once this much time or less remains. */
const soonMs = 24 * 3_600_000;

export function deadlineState(
  deadline: { dueAt: string; doneAt: string | null },
  now = Date.now(),
): DeadlineState {
  const due = Date.parse(deadline.dueAt);
  if (deadline.doneAt) return Date.parse(deadline.doneAt) < due ? 'done' : 'done_late';
  if (now >= due) return 'overdue';
  return due - now <= soonMs ? 'soon' : 'open';
}
