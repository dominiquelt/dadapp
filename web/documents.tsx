import { useState } from 'react';
import { Link } from 'react-router';
import type { ClaimDocument, DocumentStatus, DocumentSummary } from '../server/documents.ts';
import { api, RequestError } from './api.ts';
import { ErrorNote, LoadState, useLoad } from './form.tsx';

export const statusNames: Record<DocumentStatus, string> = {
  missing: 'Brak',
  received: 'Otrzymany',
  not_applicable: 'Nie dotyczy',
};

/** How many of a claim's documents have arrived, naming those that have not. */
export function DocumentCount({ summary }: { summary: DocumentSummary }) {
  const { required, received, missing } = summary;
  if (required === 0) return <span className="muted">Nic do zebrania</span>;
  return (
    <div className="deadline">
      <span className={`badge ${missing.length > 0 ? 'badge-soon' : 'badge-done'}`}>
        Otrzymane {received} z {required}
      </span>
      {missing.length > 0 && <span>Brakuje: {missing.join(', ')}</span>}
    </div>
  );
}

export function DocumentsPanel({
  claimId,
  manager,
  onSaved,
}: {
  claimId: number;
  manager: boolean;
  onSaved: () => void;
}) {
  const { data, error, reload } = useLoad<{ documents: ClaimDocument[] }>(`/claims/${claimId}/documents`);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<RequestError | null>(null);

  async function setStatus(typeId: number, status: string) {
    setSaving(true);
    setFailure(null);
    try {
      await api('PUT', `/claims/${claimId}/documents/${typeId}`, { status });
      await reload();
      onSaved();
    } catch (caught) {
      setFailure(caught instanceof RequestError ? caught : new RequestError('internal'));
    } finally {
      setSaving(false);
    }
  }

  const count = (status: DocumentStatus) => data?.documents.filter((item) => item.status === status).length ?? 0;
  return (
    <section className="panel">
      <h2>Dokumenty</h2>
      <LoadState data={data} error={error} onRetry={reload} />
      <ErrorNote error={failure} />
      {data?.documents.length === 0 && (
        <p className="muted">
          Lista wymaganych dokumentów jest pusta.{' '}
          {manager ? <Link to="/dokumenty">Dodaj dokumenty</Link> : 'Listę uzupełnia kierownik.'}
        </p>
      )}
      {data && data.documents.length > 0 && (
        <>
          <p>
            Otrzymane: {count('received')} · Brakuje: {count('missing')} · Nie dotyczy:{' '}
            {count('not_applicable')}
          </p>
          <ul className="checklist">
            {data.documents.map((item) => (
              <li key={item.id} className={item.status === 'missing' ? 'is-missing' : undefined}>
                <label htmlFor={`document-${item.id}`}>
                  {item.name}
                  {!item.isActive && <span className="muted"> (wycofany z listy)</span>}
                </label>
                <select
                  id={`document-${item.id}`}
                  value={item.status}
                  disabled={saving}
                  onChange={(event) => void setStatus(item.id, event.target.value)}
                >
                  {Object.entries(statusNames).map(([value, name]) => (
                    <option key={value} value={value}>{name}</option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
