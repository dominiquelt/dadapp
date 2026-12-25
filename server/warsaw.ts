// Conversion between UTC instants and Warsaw calendar days and clock times. No Node imports: the
// web app uses it too.

const format = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Warsaw',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** The Warsaw day (YYYY-MM-DD) and time (HH:mm:ss) of an instant. */
export function toWarsaw(instant: string | number) {
  const parts = Object.fromEntries(
    format.formatToParts(new Date(instant)).map(({ type, value }) => [type, value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}:${parts.second}`,
  };
}

/** How far Warsaw clocks are ahead of UTC at an instant, in milliseconds. */
function offset(instant: number) {
  const local = toWarsaw(instant);
  return Date.parse(`${local.date}T${local.time}Z`) - Math.floor(instant / 1000) * 1000;
}

/** The ISO instant at which Warsaw clocks show this day and time. */
export function fromWarsaw(date: string, time = '00:00:00'): string {
  const wall = Date.parse(`${date}T${time}Z`);
  const guess = wall - offset(wall);
  return new Date(wall - offset(guess)).toISOString();
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
