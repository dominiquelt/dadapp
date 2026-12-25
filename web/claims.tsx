import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import type { ClaimView } from '../server/claims.ts';
import type { User } from '../server/users.ts';
import { api } from './api.ts';
import { DeadlineStatus, formatDateTime } from './deadline.tsx';
import { ErrorNote, Field, LoadState, Select, SubmitButton, useLoad, useSubmit } from './form.tsx';

export function ClaimsPage({ me }: { me: User }) {
  const manager = me.role === 'manager';
  const [params, setParams] = useSearchParams();
  const scope = manager && params.get('zakres') !== 'moje' ? 'all' : 'mine';
  const { data, error, reload } = useLoad<{ claims: ClaimView[] }>(`/claims?scope=${scope}`);

  return (
    <main>
      <div className="page-header">
        <h1>{scope === 'all' ? 'Wszystkie szkody' : 'Moje szkody'}</h1>
        <Link className="button primary" to="/szkody/nowa">Nowa szkoda</Link>
      </div>
      {manager && (
        <fieldset className="tabs">
          <legend className="visually-hidden">Zakres listy</legend>
          <label>
            <input type="radio" name="scope" checked={scope === 'all'} onChange={() => setParams({})} />
            <span>Wszystkie szkody</span>
          </label>
          <label>
            <input
              type="radio"
              name="scope"
              checked={scope === 'mine'}
              onChange={() => setParams({ zakres: 'moje' })}
            />
            <span>Moje szkody</span>
          </label>
        </fieldset>
      )}
      <LoadState data={data} error={error} onRetry={reload} />
      {data?.claims.length === 0 && <p className="muted">Nie ma jeszcze żadnych szkód.</p>}
      {data && data.claims.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">Pojazd</th>
              <th scope="col">Numer szkody</th>
              <th scope="col">Doradca</th>
              <th scope="col">Utworzono</th>
              <th scope="col">Ocena i kosztorys (48 godz.)</th>
              <th scope="col">Zatwierdzenie (7 dni)</th>
            </tr>
          </thead>
          <tbody>
            {data.claims.map((claim) => (
              <tr key={claim.id}>
                <th scope="row">
                  <Link to={`/szkody/${claim.id}`}>{claim.registrationNumber}</Link>
                  <div className="muted">{claim.make} {claim.model}</div>
                </th>
                <td data-label="Numer szkody">{claim.claimNumber}</td>
                <td data-label="Doradca">{claim.assigneeName}</td>
                <td data-label="Utworzono">{formatDateTime(claim.createdAt)}</td>
                <td data-label="Ocena i kosztorys">
                  <DeadlineStatus deadline={claim.assessmentDeadline} />
                </td>
                <td data-label="Zatwierdzenie">
                  {claim.approvalDeadline ? (
                    <DeadlineStatus deadline={claim.approvalDeadline} />
                  ) : (
                    <span className="muted">Po kosztorysie</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}

export type ClaimFields = Pick<ClaimView, 'claimNumber' | 'registrationNumber' | 'make' | 'model'>;

export function ClaimInputs({
  value,
  onChange,
  errors,
}: {
  value: ClaimFields;
  onChange: (value: ClaimFields) => void;
  errors: Record<string, string>;
}) {
  const input = (key: keyof ClaimFields, label: string) => (
    <Field
      label={label}
      autoComplete="off"
      value={value[key]}
      onValue={(next) => onChange({ ...value, [key]: next })}
      error={errors[key]}
    />
  );
  return (
    <>
      {input('registrationNumber', 'Numer rejestracyjny')}
      {input('make', 'Marka')}
      {input('model', 'Model')}
      {input('claimNumber', 'Numer szkody (od ubezpieczyciela)')}
    </>
  );
}

/** Only managers can choose an advisor; the list of accounts is theirs alone. */
export function AdvisorSelect({
  value,
  onValue,
  error,
  emptyLabel,
}: {
  value: string;
  onValue: (value: string) => void;
  error: string | undefined;
  emptyLabel: string;
}) {
  const { data, error: loadError, reload } = useLoad<{ users: User[] }>('/users');
  if (!data) return <LoadState data={data} error={loadError} onRetry={reload} />;
  const advisors = data.users.filter((user) => user.role === 'advisor' && user.isActive);
  return (
    <Select label="Doradca" value={value} onValue={onValue} error={error}>
      {!advisors.some((user) => String(user.id) === value) && <option value={value}>{emptyLabel}</option>}
      {advisors.map((user) => (
        <option key={user.id} value={user.id}>{user.fullName}</option>
      ))}
    </Select>
  );
}

export function NewClaimPage({ me }: { me: User }) {
  const navigate = useNavigate();
  const [value, setValue] = useState<ClaimFields>({
    claimNumber: '',
    registrationNumber: '',
    make: '',
    model: '',
  });
  const [assigneeId, setAssigneeId] = useState('');
  const { submit, pending, error, fields } = useSubmit(async () => {
    const result = await api<{ claim: ClaimView }>('POST', '/claims', {
      ...value,
      ...(assigneeId && { assigneeId: Number(assigneeId) }),
    });
    void navigate(`/szkody/${result.claim.id}`, { replace: true });
  });

  return (
    <main>
      <h1>Nowa szkoda</h1>
      <form className="form-section" onSubmit={submit} noValidate>
        <ErrorNote error={error} />
        <ClaimInputs value={value} onChange={setValue} errors={fields} />
        {me.role === 'manager' && (
          <AdvisorSelect
            value={assigneeId}
            onValue={setAssigneeId}
            error={fields.assigneeId}
            emptyLabel="Wybiorę później"
          />
        )}
        <p className="muted">Od zapisania szkody liczy się 48 godzin na ocenę i kosztorys.</p>
        <div className="actions">
          <SubmitButton pending={pending}>Zapisz szkodę</SubmitButton>
          <Link className="button" to="/szkody">Anuluj</Link>
        </div>
      </form>
    </main>
  );
}
