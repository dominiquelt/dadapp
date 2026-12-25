import { useEffect, useState } from 'react';
import { deadlineState, type DeadlineState } from '../server/deadline-state.ts';
import type { Deadline } from '../server/deadlines.ts';
import { addDays, toWarsaw } from '../server/warsaw.ts';

export const formatDate = (date: string) => date.split('-').toReversed().join('.');

export function formatDateTime(instant: string) {
  const { date, time } = toWarsaw(instant);
  return `${formatDate(date)}, ${time.slice(0, 5)}`;
}

/** A deadline at midnight reads as the end of the day before it, not as the start of the next. */
function formatDue(dueAt: string) {
  const { date, time } = toWarsaw(dueAt);
  if (time !== '00:00:00') return formatDateTime(dueAt);
  return `${formatDate(addDays(date, -1))}, 24:00`;
}

/** Real time between two instants, to the two largest units. */
function duration(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return `${days} ${days === 1 ? 'dzień' : 'dni'} ${hours} godz.`;
  return hours > 0 ? `${hours} godz. ${minutes % 60} min` : `${minutes} min`;
}

const stateText: Record<DeadlineState, string> = {
  open: 'W terminie',
  soon: 'Termin blisko',
  overdue: 'Po terminie',
  done: 'Wykonano w terminie',
  done_late: 'Wykonano po terminie',
};

/** The current time, refreshed so that remaining time does not go stale on an open page. */
export function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function DeadlineStatus({ deadline, closed }: { deadline: Deadline; closed: boolean }) {
  const now = useNow();
  // Nothing is due on a closed claim.
  if (closed && !deadline.doneAt) return <span className="muted">Nieukończone przed zamknięciem szkody</span>;
  const state = deadlineState(deadline, now);
  const difference = Date.parse(deadline.dueAt) - now;
  return (
    <div className="deadline">
      <span className={`badge badge-${state}`}>{stateText[state]}</span>
      <span>do {formatDue(deadline.dueAt)}</span>
      {!deadline.doneAt && (
        <span className="muted">
          {difference > 0 ? `pozostały czas: ${duration(difference)}` : `spóźnienie: ${duration(-difference)}`}
        </span>
      )}
      {deadline.holidaysMissing && (
        <span className="warning">Brak listy dni wolnych na ten rok. Termin może być błędny.</span>
      )}
    </div>
  );
}
