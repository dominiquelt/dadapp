import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import type { ClaimView } from '../server/claims.ts';
import type { User } from '../server/users.ts';
import { api } from './api.ts';
import { DeadlineStatus, formatDate, formatDateTime, useNow } from './deadline.tsx';
import { DocumentCount } from './documents.tsx';
import { ErrorNote, Field, LoadState, Select, SubmitButton, useLoad, useRefresh, useSubmit } from './form.tsx';
import { InspectionStatus } from './inspection.tsx';
import {
  filterClaims,
  filterKeys,
  type Filters,
  sortClaims,
  sortNames,
  type Sort,
  stageNames,
  stageOf,
} from './overview.ts';
import { ApprovalNote, NextSteps } from './process.tsx';
import { approvalParams, liabilityParams, orderParams, partsParams } from './statuses.ts';

type SetParam = (key: string, value: string) => void;

const choices = (params: Record<string, { label: string }>) =>
  Object.entries(params).map(([value, { label }]): [string, string] => [value, label]);

function ClaimFilters({
  claims,
  filters,
  sort,
  manager,
  onParam,
}: {
  claims: ClaimView[];
  filters: Filters;
  sort: Sort;
  manager: boolean;
  onParam: SetParam;
}) {
  const advisors = [...new Map(claims.map((claim) => [claim.assigneeId, claim.assigneeName]))].toSorted(
    (a, b) => a[1].localeCompare(b[1], 'pl'),
  );
  const field = (key: keyof Filters, label: string, type = 'search') => (
    <Field
      label={label}
      type={type}
      autoComplete="off"
      value={filters[key] ?? ''}
      onValue={(value) => onParam(key, value)}
    />
  );
  const select = (key: keyof Filters, label: string, options: [string | number, string][]) => (
    <Select label={label} value={filters[key] ?? ''} onValue={(value) => onParam(key, value)}>
      <option value="">Wszystkie</option>
      {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </Select>
  );
  return (
    <search className="filters">
      <Select label="Stan szkody" value={filters.stan ?? ''} onValue={(value) => onParam('stan', value)}>
        <option value="">Otwarte</option>
        <option value="zamkniete">Zamknięte</option>
        <option value="wszystkie">Wszystkie</option>
      </Select>
      {field('numer', 'Numer szkody')}
      {field('rejestracja', 'Numer rejestracyjny')}
      {field('pojazd', 'Marka i model')}
      {manager && select('doradca', 'Doradca', advisors)}
      {select('etap', 'Etap', [
        ['ocena', stageNames.assessment],
        ['zatwierdzenie', stageNames.approval],
        ['zatwierdzone', stageNames.approved],
      ])}
      {select('termin', 'Termin', [
        ['po', 'Po terminie'],
        ['blisko', 'Termin blisko'],
        ['w', 'W terminie'],
      ])}
      {select('ogledziny', 'Oględziny', [
        ['czeka', 'Czeka na oględziny'],
        ['wykonane', 'Wykonane'],
      ])}
      {select('dokumenty', 'Dokumenty', [
        ['braki', 'Brakuje dokumentów'],
        ['komplet', 'Komplet'],
        ['niewybrane', 'Nie wybrano'],
      ])}
      {select('zatwierdzenie', 'Status zatwierdzenia', choices(approvalParams))}
      {select('odpowiedzialnosc', 'Odpowiedzialność', choices(liabilityParams))}
      {select('czesci', 'Części', choices(partsParams))}
      {select('zlecenie', 'Zlecenie naprawy', choices(orderParams))}
      {field('od', 'Utworzono od', 'date')}
      {field('do', 'Utworzono do', 'date')}
      <Select label="Sortowanie" value={sort} onValue={(value) => onParam('sortuj', value)}>
        {Object.entries(sortNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </Select>
    </search>
  );
}

export function ClaimsPage({ me }: { me: User }) {
  const manager = me.role === 'manager';
  const [params, setParams] = useSearchParams();
  const scope = manager && params.get('zakres') !== 'moje' ? 'all' : 'mine';
  const { data, error, reload } = useLoad<{ claims: ClaimView[] }>(`/claims?scope=${scope}`);
  useRefresh(reload);
  const now = useNow();

  // Filters and sorting live in the address, so they survive going into a claim and back.
  const filters: Filters = Object.fromEntries(filterKeys.map((key) => [key, params.get(key) ?? '']));
  const filtered = filterKeys.some((key) => filters[key]);
  const requested = params.get('sortuj') ?? '';
  const sort: Sort = Object.hasOwn(sortNames, requested) ? (requested as Sort) : 'termin';
  const shown = sortClaims(filterClaims(data?.claims ?? [], filters, now), sort);
  const inState = filterClaims(data?.claims ?? [], { stan: filters.stan ?? '' }, now);
  // Someone searching for a car must learn that it is among the closed claims.
  const hiddenClosed =
    !filters.stan && (filters.numer || filters.rejestracja || filters.pojazd)
      ? filterClaims(data?.claims ?? [], { ...filters, stan: 'zamkniete' }, now).length
      : 0;
  const setParam: SetParam = (key, value) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  const clearFilters = () => {
    for (const key of filterKeys) params.delete(key);
    setParams(params, { replace: true });
  };

  return (
    <main className="wide">
      <div className="page-header">
        <h1>{scope === 'all' ? 'Wszystkie szkody' : 'Moje szkody'}</h1>
        <Link className="button primary" to="/szkody/nowa">Nowa szkoda</Link>
      </div>
      {manager && (
        <fieldset className="tabs">
          <legend className="visually-hidden">Zakres listy</legend>
          <label>
            <input type="radio" name="scope" checked={scope === 'all'} onChange={() => setParam('zakres', '')} />
            <span>Wszystkie szkody</span>
          </label>
          <label>
            <input
              type="radio"
              name="scope"
              checked={scope === 'mine'}
              onChange={() => setParam('zakres', 'moje')}
            />
            <span>Moje szkody</span>
          </label>
        </fieldset>
      )}
      <LoadState data={data} error={error} onRetry={reload} />
      {data?.claims.length === 0 && <p className="muted">Nie ma jeszcze żadnych szkód.</p>}
      {data && data.claims.length > 0 && (
        <>
          <ClaimFilters
            claims={data.claims}
            filters={filters}
            sort={sort}
            manager={manager}
            onParam={setParam}
          />
          <div className="page-header">
            <output className="muted">Liczba szkód: {shown.length} z {inState.length}</output>
            {filtered && <button type="button" onClick={clearFilters}>Wyczyść filtry</button>}
          </div>
        </>
      )}
      {hiddenClosed > 0 && (
        <p className="note">
          Pasujące zamknięte szkody: {hiddenClosed}.{' '}
          <button type="button" className="link" onClick={() => setParam('stan', 'wszystkie')}>Pokaż także zamknięte</button>
        </p>
      )}
      {data && data.claims.length > 0 && shown.length === 0 && (
        <p className="muted">Żadna szkoda nie pasuje do filtrów.</p>
      )}
      {shown.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">Pojazd</th>
              <th scope="col">Numer szkody</th>
              <th scope="col">Doradca</th>
              <th scope="col">Utworzono</th>
              <th scope="col">Etap</th>
              <th scope="col">Oględziny i dokumenty</th>
              <th scope="col">Ocena i kosztorys (48 godz.)</th>
              <th scope="col">Zatwierdzenie (7 dni)</th>
              <th scope="col">Dalsze kroki</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((claim) => (
              <tr key={claim.id}>
                <th scope="row">
                  <Link to={`/szkody/${claim.id}`}>{claim.registrationNumber}</Link>
                  <div className="muted">{claim.make} {claim.model}</div>
                </th>
                <td data-label="Numer szkody">{claim.claimNumber}</td>
                <td data-label="Doradca">{claim.assigneeName}</td>
                <td data-label="Utworzono" className="nowrap">{formatDateTime(claim.createdAt)}</td>
                <td data-label="Etap">
                  {stageNames[stageOf(claim)]}
                  {claim.releasedOn && <div className="muted">Auto wydane {formatDate(claim.releasedOn)}</div>}
                </td>
                <td data-label="Oględziny i dokumenty">
                  <InspectionStatus claim={claim} />
                  <DocumentCount summary={claim.documents} />
                </td>
                <td data-label="Ocena i kosztorys">
                  <DeadlineStatus deadline={claim.assessmentDeadline} closed={claim.releasedOn !== null} />
                </td>
                <td data-label="Zatwierdzenie">
                  <ApprovalNote claim={claim} />
                  {claim.approvalDeadline ? (
                    <DeadlineStatus deadline={claim.approvalDeadline} closed={claim.releasedOn !== null} />
                  ) : (
                    <span className="muted">{claim.releasedOn ? '—' : 'Po kosztorysie'}</span>
                  )}
                </td>
                <td data-label="Dalsze kroki">
                  <NextSteps claim={claim} />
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
