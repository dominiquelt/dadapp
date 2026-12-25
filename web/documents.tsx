import { useId, useState } from 'react';
import { documentNameKey } from '../server/document-names.ts';
import type { ClaimDocument, DocumentSummary, DocumentType } from '../server/documents.ts';
import { api, RequestError } from './api.ts';
import { LoadState, useLoad } from './form.tsx';
import { message } from './messages.ts';

const statusName = (status: unknown) => (status === 'received' ? 'Otrzymany' : 'Brak');

/** A line of the claim history. A null status means the document was not on the claim. */
export function describeDocument(name: string, from: unknown, to: unknown) {
  if (from === null) return `Dodano dokument „${name}”`;
  if (to === null) return `Usunięto dokument „${name}” (stan: ${statusName(from)})`;
  return `Dokument „${name}”: ${statusName(from)} → ${statusName(to)}`;
}

/** How many of a claim's documents have arrived, naming those that have not. */
export function DocumentCount({ summary }: { summary: DocumentSummary }) {
  const { required, received, missing } = summary;
  if (required === 0) return <span className="muted">Nie wybrano dokumentów</span>;
  return (
    <div className="deadline">
      <span className={`badge ${missing.length > 0 ? 'badge-soon' : 'badge-done'}`}>
        Otrzymane {received} z {required}
      </span>
      {missing.length > 0 && <span>Brakuje: {missing.join(', ')}</span>}
    </div>
  );
}

type Choice = { key: string; label: string; body: { typeId: number } | { name: string } };

/** A search box over the document list that can also add a new name to it. */
function DocumentPicker({
  options,
  chosen,
  disabled,
  onPick,
}: {
  options: DocumentType[];
  chosen: ClaimDocument[];
  disabled: boolean;
  onPick: (body: Choice['body']) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);

  const name = query.trim().replace(/\s+/g, ' ');
  const key = documentNameKey(name);
  const same = key ? options.find((option) => documentNameKey(option.name) === key) : undefined;
  const taken = new Set(chosen.map((document) => document.id));
  const choices: Choice[] = options
    .filter((option) => option.isActive && !taken.has(option.id) && documentNameKey(option.name).includes(key))
    // An existing document with the same name comes first, so that Enter picks it.
    .toSorted((a, b) => Number(b === same) - Number(a === same))
    .map((option) => ({ key: String(option.id), label: option.name, body: { typeId: option.id } }));
  if (key && !same) choices.push({ key: 'new', label: `Utwórz „${name}”`, body: { name } });
  const active = Math.min(highlighted, choices.length - 1);

  let hint = choices.length === 0 ? 'Wpisz nazwę nowego dokumentu.' : '';
  if (same && !same.isActive) hint = `„${same.name}”: ${message('document_withdrawn')}`;
  else if (same && taken.has(same.id)) hint = `„${same.name}” jest już wybrany.`;

  function pick(choice: Choice) {
    setQuery('');
    setHighlighted(0);
    onPick(choice.body);
  }

  return (
    <div className="picker">
      <input
        role="combobox"
        aria-label="Dodaj dokument"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open && active >= 0 ? `${id}-${choices[active]!.key}` : undefined}
        placeholder="Wybierz lub wpisz nazwę dokumentu…"
        autoComplete="off"
        maxLength={100}
        value={query}
        readOnly={disabled}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlighted(0);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            if (open && choices.length > 0) setHighlighted((active + step + choices.length) % choices.length);
            setOpen(true);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            if (open && !disabled && choices[active]) pick(choices[active]);
          } else if (event.key === 'Escape') {
            setOpen(false);
          }
        }}
      />
      {/* The ARIA combobox pattern: <datalist> cannot offer "create" or explain a refused name. The
          keyboard stays in the input, which handles the arrows and Enter. */}
      {/* oxlint-disable jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-element-to-interactive-role, jsx-a11y/prefer-tag-over-role, jsx-a11y/click-events-have-key-events */}
      {open && (
        // Keeps the focus in the input while the list is clicked or scrolled.
        <div className="picker-menu" onMouseDown={(event) => event.preventDefault()}>
          {hint && <p className="muted">{hint}</p>}
          <ul id={`${id}-list`} role="listbox" aria-label="Dokumenty do wyboru">
            {choices.map((choice, index) => (
              <li
                key={choice.key}
                id={`${id}-${choice.key}`}
                role="option"
                aria-selected={index === active}
                onMouseEnter={() => setHighlighted(index)}
                onClick={() => !disabled && pick(choice)}
              >
                {choice.label}
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* oxlint-enable jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-element-to-interactive-role, jsx-a11y/prefer-tag-over-role, jsx-a11y/click-events-have-key-events */}
    </div>
  );
}

export function DocumentsPanel({ claimId, onSaved }: { claimId: number; onSaved: () => void }) {
  const path = `/claims/${claimId}/documents`;
  const { data, error, reload } = useLoad<{ documents: ClaimDocument[]; options: DocumentType[] }>(path);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<RequestError | null>(null);

  async function save(method: string, url: string, body?: object) {
    setSaving(true);
    setFailure(null);
    try {
      await api(method, url, body);
      onSaved();
    } catch (caught) {
      setFailure(caught instanceof RequestError ? caught : new RequestError('internal'));
    } finally {
      // Also after a failure: someone else may have just added the same name.
      await reload();
      setSaving(false);
    }
  }

  const received = data?.documents.filter((document) => document.received).length ?? 0;
  return (
    <section className="panel">
      <h2>Dokumenty</h2>
      <LoadState data={data} error={error} onRetry={reload} />
      {failure && (
        <p className="note note-error" role="alert">{message(failure.fields.name ?? failure.code)}</p>
      )}
      {data && (
        <>
          <p>
            {data.documents.length === 0
              ? 'Wybierz dokumenty wymagane w tej szkodzie.'
              : `Otrzymane: ${received} z ${data.documents.length}. Zaznacz dokumenty, które już dotarły.`}
          </p>
          <ul className="chips">
            {data.documents.map((document) => (
              <li key={document.id} className={document.received ? 'chip is-received' : 'chip'}>
                <label>
                  <input
                    type="checkbox"
                    checked={document.received}
                    disabled={saving}
                    onChange={(event) =>
                      void save('PUT', `${path}/${document.id}`, { received: event.target.checked })
                    }
                  />
                  {document.name}
                </label>
                <button
                  type="button"
                  aria-label={`Usuń ze szkody: ${document.name}`}
                  disabled={saving}
                  onClick={() => void save('DELETE', `${path}/${document.id}`)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <DocumentPicker
            options={data.options}
            chosen={data.documents}
            disabled={saving}
            onPick={(body) => void save('POST', path, body)}
          />
        </>
      )}
    </section>
  );
}
