import { useState } from 'react';
import type { ClaimView } from '../server/claims.ts';
import { toWarsaw } from '../server/warsaw.ts';
import { api } from './api.ts';
import { formatDate } from './deadline.tsx';
import { ErrorNote, Field, SubmitButton, useSubmit } from './form.tsx';

export function InspectionStatus({ claim }: { claim: ClaimView }) {
  const { inspectionDate: date, inspectionDone: done } = claim;
  return (
    <div className="deadline">
      <span className={done ? 'badge badge-done' : 'badge'}>{done ? 'Oględziny wykonane' : 'Czeka na oględziny'}</span>
      {date && <span>{done ? '' : 'planowane: '}{formatDate(date)}</span>}
    </div>
  );
}

export function InspectionForm({
  claim,
  onSaved,
  onClose,
}: {
  claim: ClaimView;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [date, setDate] = useState(() => claim.inspectionDate ?? toWarsaw(Date.now()).date);
  const [done, setDone] = useState(claim.inspectionDone);
  const { submit, pending, error, fields } = useSubmit(async () => {
    await api('PUT', `/claims/${claim.id}/inspection`, { date: date || null, done }, claim.version);
    onSaved();
  });
  return (
    <form onSubmit={submit} noValidate>
      <ErrorNote error={error} />
      <Field label="Data oględzin" type="date" value={date} onValue={setDate} error={fields.date} />
      <label className="choice">
        <input type="checkbox" checked={done} onChange={(event) => setDone(event.target.checked)} />
        Oględziny wykonane
      </label>
      <div className="actions">
        <SubmitButton pending={pending}>Zapisz</SubmitButton>
        <button type="button" onClick={onClose}>Anuluj</button>
      </div>
    </form>
  );
}
