import { useState } from 'react';
import type { DocumentType } from '../server/documents.ts';
import { api } from './api.ts';
import { Dialog, ErrorNote, Field, LoadState, SubmitButton, useLoad, useSubmit } from './form.tsx';

function AddForm({ onAdded }: { onAdded: () => void }) {
  const [name, setName] = useState('');
  const { submit, pending, error, fields } = useSubmit(async () => {
    await api('POST', '/document-types', { name });
    setName('');
    onAdded();
  });
  return (
    <form className="form-section" onSubmit={submit} noValidate>
      <h2>Dodaj dokument</h2>
      <ErrorNote error={error} />
      <Field label="Nazwa dokumentu" autoComplete="off" value={name} onValue={setName} error={fields.name} />
      <SubmitButton pending={pending}>Dodaj</SubmitButton>
    </form>
  );
}

function RenameForm({ type, onDone, onClose }: { type: DocumentType; onDone: () => void; onClose: () => void }) {
  const [name, setName] = useState(type.name);
  const { submit, pending, error, fields } = useSubmit(async () => {
    await api('PATCH', `/document-types/${type.id}`, { name });
    onDone();
  });
  return (
    <form onSubmit={submit} noValidate>
      <ErrorNote error={error} />
      <Field label="Nazwa dokumentu" autoComplete="off" value={name} onValue={setName} error={fields.name} />
      <div className="actions">
        <SubmitButton pending={pending}>Zapisz</SubmitButton>
        <button type="button" onClick={onClose}>Anuluj</button>
      </div>
    </form>
  );
}

function Row({ type, onRename, onDone }: { type: DocumentType; onRename: () => void; onDone: () => Promise<void> }) {
  const { submit, pending, error } = useSubmit(async () => {
    await api('PATCH', `/document-types/${type.id}`, { isActive: !type.isActive });
    await onDone();
  });
  const action = type.isActive ? 'Wycofaj' : 'Przywróć';
  return (
    <tr className={type.isActive ? undefined : 'inactive'}>
      <th scope="row">{type.name}</th>
      <td data-label="Stan">
        {type.isActive ? 'Wymagany' : 'Wycofany'}
        <ErrorNote error={error} />
      </td>
      <td className="row-actions">
        <button type="button" className="link" aria-label={`Zmień nazwę: ${type.name}`} onClick={onRename}>
          Zmień nazwę
        </button>
        <button
          type="button"
          className="link"
          aria-label={`${action}: ${type.name}`}
          disabled={pending}
          onClick={() => void submit()}
        >
          {action}
        </button>
      </td>
    </tr>
  );
}

export function DocumentTypesPage() {
  const { data, error, reload } = useLoad<{ documentTypes: DocumentType[] }>('/document-types');
  const [renaming, setRenaming] = useState<DocumentType | null>(null);
  return (
    <main>
      <h1>Wymagane dokumenty</h1>
      <p className="muted">
        Każda szkoda, także istniejąca, wymaga dokumentów z tej listy. W szkodzie można oznaczyć dokument
        jako „Nie dotyczy”. Wycofany dokument pozostaje tylko tam, gdzie już go otrzymano lub oznaczono.
      </p>
      <LoadState data={data} error={error} onRetry={reload} />
      {data && (
        <>
          <AddForm onAdded={() => void reload()} />
          {data.documentTypes.length === 0 ? (
            <p className="muted">Lista jest pusta. Dodaj pierwszy dokument.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th scope="col">Dokument</th>
                  <th scope="col">Stan</th>
                  <th scope="col"><span className="visually-hidden">Czynności</span></th>
                </tr>
              </thead>
              <tbody>
                {data.documentTypes.map((type) => (
                  <Row key={type.id} type={type} onRename={() => setRenaming(type)} onDone={reload} />
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      {renaming && (
        <Dialog title="Zmień nazwę dokumentu" onClose={() => setRenaming(null)}>
          <RenameForm
            type={renaming}
            onClose={() => setRenaming(null)}
            onDone={() => {
              setRenaming(null);
              void reload();
            }}
          />
        </Dialog>
      )}
    </main>
  );
}
