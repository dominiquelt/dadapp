import { useState } from 'react';
import type { Holiday } from '../server/holiday-routes.ts';
import { toWarsaw } from '../server/warsaw.ts';
import { api } from './api.ts';
import { formatDate } from './deadline.tsx';
import { Dialog, ErrorNote, Field, LoadState, Select, SubmitButton, useLoad, useSubmit } from './form.tsx';

const weekday = new Intl.DateTimeFormat('pl-PL', { weekday: 'long', timeZone: 'UTC' });

function AddForm({ onAdded }: { onAdded: (date: string) => void }) {
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const { submit, pending, error, fields } = useSubmit(async () => {
    await api('POST', '/holidays', { date, name });
    onAdded(date);
    setDate('');
    setName('');
  });
  return (
    <form className="form-section" onSubmit={submit} noValidate>
      <h2>Dodaj dzień wolny</h2>
      <ErrorNote error={error} />
      <Field label="Data" type="date" value={date} onValue={setDate} error={fields.date} />
      <Field label="Nazwa" autoComplete="off" value={name} onValue={setName} error={fields.name} />
      <SubmitButton pending={pending}>Dodaj dzień</SubmitButton>
    </form>
  );
}

function RemoveForm({ holiday, onDone, onClose }: { holiday: Holiday; onDone: () => void; onClose: () => void }) {
  const { submit, pending, error } = useSubmit(async () => {
    await api('DELETE', `/holidays/${holiday.date}`);
    onDone();
  });
  return (
    <form onSubmit={submit}>
      <ErrorNote error={error} />
      <p>
        {formatDate(holiday.date)}, {holiday.name}. Ten dzień zacznie być liczony w terminach, także w
        już istniejących szkodach.
      </p>
      <div className="actions">
        <SubmitButton pending={pending}>Usuń dzień</SubmitButton>
        <button type="button" onClick={onClose}>Anuluj</button>
      </div>
    </form>
  );
}

export function HolidaysPage() {
  const { data, error, reload } = useLoad<{ holidays: Holiday[] }>('/holidays');
  const [thisYear] = useState(() => toWarsaw(Date.now()).date.slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const [removing, setRemoving] = useState<Holiday | null>(null);
  const listed = data?.holidays.map(({ date }) => date.slice(0, 4)) ?? [];
  const years = [...new Set([...listed, thisYear, year])].toSorted();
  const shown = data?.holidays.filter(({ date }) => date.startsWith(year)) ?? [];
  const nextYear = String(Number(thisYear) + 1);

  return (
    <main>
      <h1>Dni wolne</h1>
      <p className="muted">
        Terminy nie liczą niedziel ani dni z tej listy. Soboty są liczone. Zmiana listy przelicza też
        terminy w istniejących szkodach.
      </p>
      <LoadState data={data} error={error} onRetry={reload} />
      {data && (
        <>
          {[thisYear, nextYear]
            .filter((needed) => !listed.includes(needed))
            .map((missing) => (
              <p key={missing} className="note note-warning">
                Brak dni wolnych na rok {missing}. Terminy w tym roku mogą być błędne.
              </p>
            ))}
          <AddForm
            onAdded={(date) => {
              setYear(date.slice(0, 4));
              void reload();
            }}
          />
          <div className="form-section">
            <Select label="Rok" value={year} onValue={setYear}>
              {years.map((option) => <option key={option}>{option}</option>)}
            </Select>
          </div>
          {shown.length === 0 ? (
            <p className="muted">Brak dni wolnych w roku {year}.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th scope="col">Data</th>
                  <th scope="col">Dzień</th>
                  <th scope="col">Nazwa</th>
                  <th scope="col"><span className="visually-hidden">Czynności</span></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((holiday) => (
                  <tr key={holiday.date}>
                    <th scope="row">{formatDate(holiday.date)}</th>
                    <td data-label="Dzień">{weekday.format(new Date(holiday.date))}</td>
                    <td data-label="Nazwa">{holiday.name}</td>
                    <td className="row-actions">
                      <button
                        type="button"
                        className="link"
                        aria-label={`Usuń: ${formatDate(holiday.date)} ${holiday.name}`}
                        onClick={() => setRemoving(holiday)}
                      >
                        Usuń
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      {removing && (
        <Dialog title="Usunąć dzień wolny?" onClose={() => setRemoving(null)}>
          <RemoveForm
            holiday={removing}
            onClose={() => setRemoving(null)}
            onDone={() => {
              setRemoving(null);
              void reload();
            }}
          />
        </Dialog>
      )}
    </main>
  );
}
