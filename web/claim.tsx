import { useState } from 'react';
import { Link, useParams } from 'react-router';
import type { ClaimView, TimelineEntry } from '../server/claims.ts';
import { type EstimateField, estimateFields } from '../server/estimate.ts';
import type { RepairOrder } from '../server/statuses.ts';
import type { User } from '../server/users.ts';
import { toWarsaw } from '../server/warsaw.ts';
import { api } from './api.ts';
import { AdvisorSelect, ClaimInputs } from './claims.tsx';
import { DeadlineStatus, formatDate, formatDateTime } from './deadline.tsx';
import { describeDocument, DocumentsPanel } from './documents.tsx';
import { estimateLabels, formatEstimate, inputAmount, readAmount } from './estimate.ts';
import { Buttons, Dialog, ErrorNote, Field, LoadState, useLoad, useSubmit } from './form.tsx';
import { InspectionForm, InspectionStatus } from './inspection.tsx';
import {
  ApprovalForm,
  ApprovalPanel,
  describeProcess,
  LiabilityForm,
  LiabilityPanel,
  PartsForm,
  PartsPanel,
  RepairOrderForm,
  RepairOrdersPanel,
} from './process.tsx';

type Saved = (claim: ClaimView) => void;
type FormProps = { claim: ClaimView; onSaved: Saved; onClose: () => void };

function EditForm({ claim, onSaved, onClose }: FormProps) {
  const [value, setValue] = useState({
    claimNumber: claim.claimNumber,
    registrationNumber: claim.registrationNumber,
    make: claim.make,
    model: claim.model,
  });
  const { submit, pending, error, fields } = useSubmit(async () => {
    onSaved((await api<{ claim: ClaimView }>('PATCH', `/claims/${claim.id}`, value, claim.version)).claim);
  });
  return (
    <form onSubmit={submit} noValidate>
      <ErrorNote error={error} />
      <ClaimInputs value={value} onChange={setValue} errors={fields} />
      <Buttons pending={pending} label="Zapisz zmiany" onClose={onClose} />
    </form>
  );
}

function AssignForm({ claim, onSaved, onClose }: FormProps) {
  const [assigneeId, setAssigneeId] = useState(String(claim.assigneeId));
  const { submit, pending, error, fields } = useSubmit(async () => {
    const path = `/claims/${claim.id}/assignee`;
    onSaved((await api<{ claim: ClaimView }>('PUT', path, { assigneeId: Number(assigneeId) }, claim.version)).claim);
  });
  return (
    <form onSubmit={submit} noValidate>
      <ErrorNote error={error} />
      <AdvisorSelect
        value={assigneeId}
        onValue={setAssigneeId}
        error={fields.assigneeId}
        emptyLabel={`${claim.assigneeName} (obecnie)`}
      />
      <Buttons pending={pending} label="Przydziel" onClose={onClose} />
    </form>
  );
}

/** The value of a datetime-local input, in Warsaw time. */
function inputDateTime(instant: string | number) {
  const { date, time } = toWarsaw(instant);
  return `${date}T${time.slice(0, 5)}`;
}

/** Records or corrects the estimate: when it was made and the values written in it. */
function EstimateForm({ claim, onSaved, onClose }: FormProps) {
  const [createdAt, setCreatedAt] = useState(() => inputDateTime(claim.estimateCreatedAt ?? Date.now()));
  const [values, setValues] = useState(
    () =>
      Object.fromEntries(estimateFields.map((field) => [field, inputAmount(claim[field])])) as Record<
        EstimateField,
        string
      >,
  );
  const save = async (body: object) => {
    onSaved((await api<{ claim: ClaimView }>('PUT', `/claims/${claim.id}/estimate`, body, claim.version)).claim);
  };
  const saving = useSubmit(() =>
    save({
      createdAt,
      ...Object.fromEntries(estimateFields.map((field) => [field, readAmount(values[field])])),
    }),
  );
  const removing = useSubmit(() => save({ createdAt: null }));

  return (
    <form onSubmit={saving.submit} noValidate>
      <ErrorNote error={saving.error ?? removing.error} />
      <Field
        label="Data i godzina sporządzenia"
        type="datetime-local"
        hint="Czas polski. Od tego dnia liczy się 7 dni na zatwierdzenie."
        value={createdAt}
        onValue={setCreatedAt}
        error={saving.fields.createdAt}
      />
      {estimateFields.map((field) => (
        <Field
          key={field}
          label={estimateLabels[field]}
          inputMode="decimal"
          autoComplete="off"
          value={values[field]}
          onValue={(value) => setValues({ ...values, [field]: value })}
          error={saving.fields[field]}
        />
      ))}
      <Buttons pending={saving.pending} label="Zapisz" onClose={onClose} />
      {claim.estimateCreatedAt && (
        <button type="button" className="link" disabled={removing.pending} onClick={() => void removing.submit()}>
          Usuń kosztorys i jego dane (zapisany przez pomyłkę)
        </button>
      )}
    </form>
  );
}

/** Hands the car back, which closes the claim, or corrects or undoes that. */
function ReleaseForm({ claim, onSaved, onClose }: FormProps) {
  const [releasedOn, setReleasedOn] = useState(() => claim.releasedOn ?? toWarsaw(Date.now()).date);
  const save = async (value: string | null) => {
    const path = `/claims/${claim.id}/release`;
    onSaved((await api<{ claim: ClaimView }>('PUT', path, { releasedOn: value }, claim.version)).claim);
  };
  const saving = useSubmit(() => save(releasedOn));
  const reopening = useSubmit(() => save(null));

  return (
    <form onSubmit={saving.submit} noValidate>
      <ErrorNote error={saving.error ?? reopening.error} />
      <Field
        label="Data wydania auta"
        type="date"
        hint={claim.releasedOn ? undefined : 'Po zapisaniu szkoda zostanie zamknięta.'}
        value={releasedOn}
        onValue={setReleasedOn}
        error={saving.fields.releasedOn}
      />
      <Buttons pending={saving.pending} label={claim.releasedOn ? 'Zapisz' : 'Zamknij szkodę'} onClose={onClose} />
      {claim.releasedOn && (
        <button type="button" className="link" disabled={reopening.pending} onClick={() => void reopening.submit()}>
          Otwórz szkodę ponownie (zamknięta przez pomyłkę)
        </button>
      )}
    </form>
  );
}

const fieldNames: Record<string, string> = {
  claimNumber: 'Numer szkody',
  registrationNumber: 'Numer rejestracyjny',
  make: 'Marka',
  model: 'Model',
};

const dayOrNone = (date: unknown) => (date ? formatDate(String(date)) : 'brak');

function describe({ action, changes }: TimelineEntry): string[] {
  const { assigneeId, estimateCreatedAt } = changes;
  const { inspectionDate, inspectionDone, document, documentStatus } = changes;
  if (action === 'created') return ['Utworzono szkodę'];
  if (action === 'assigned' && assigneeId) {
    return [`Zmieniono doradcę: ${assigneeId.from} → ${assigneeId.to}`];
  }
  if (action === 'release' && changes.releasedOn) {
    const { from, to } = changes.releasedOn;
    if (!to) return ['Otwarto szkodę ponownie', `Usunięto datę wydania auta: ${dayOrNone(from)}`];
    if (!from) return [`Wydano auto i zamknięto szkodę: ${dayOrNone(to)}`];
    return [`Data wydania auta: ${dayOrNone(from)} → ${dayOrNone(to)}`];
  }
  if (action === 'estimate') {
    const values = estimateFields.flatMap((field) => {
      const change = changes[field];
      if (!change) return [];
      const { from, to } = change as { from: number | null; to: number | null };
      return [`${estimateLabels[field]}: ${formatEstimate(field, from)} → ${formatEstimate(field, to)}`];
    });
    if (!estimateCreatedAt) return ['Poprawiono dane kosztorysu', ...values];
    const { from, to } = estimateCreatedAt;
    if (!to) return ['Usunięto kosztorys', ...values];
    const verb = from ? 'Poprawiono datę kosztorysu' : 'Sporządzono ocenę i kosztorys';
    return [`${verb}: ${formatDateTime(String(to))}`, ...values];
  }
  if (action === 'inspection') {
    const lines = [];
    if (inspectionDone) {
      lines.push(inspectionDone.to ? 'Oględziny wykonane' : 'Cofnięto wykonanie oględzin');
    }
    if (inspectionDate) {
      const { from, to } = inspectionDate;
      lines.push(`Data oględzin: ${dayOrNone(from)} → ${dayOrNone(to)}`);
    }
    return lines;
  }
  if (action === 'document' && document && documentStatus) {
    return [describeDocument(String(document.to), documentStatus.from, documentStatus.to)];
  }
  const process = describeProcess(action, changes);
  if (process) return process;
  return Object.entries(changes).map(
    ([field, { from, to }]) => `${fieldNames[field] ?? field}: ${from} → ${to}`,
  );
}

function Timeline({ claimId }: { claimId: number }) {
  const { data, error, reload } = useLoad<{ entries: TimelineEntry[] }>(`/claims/${claimId}/timeline`);
  return (
    <section className="panel">
      <h2>Historia</h2>
      <LoadState data={data} error={error} onRetry={reload} />
      {data && (
        <ol className="timeline">
          {data.entries.map((entry) => (
            <li key={entry.id}>
              {describe(entry).map((line, index) => <p key={index}>{line}</p>)}
              <p className="muted">
                <time dateTime={entry.at}>{formatDateTime(entry.at)}</time>
                {`, ${entry.actorName ?? 'serwer'}`}
              </p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

type Editing =
  | 'details'
  | 'assignee'
  | 'inspection'
  | 'estimate'
  | 'approval'
  | 'liability'
  | 'parts'
  | 'release'
  | { order: RepairOrder | null };

const titles: Record<Extract<Editing, string>, string> = {
  details: 'Dane szkody',
  assignee: 'Przydziel doradcę',
  inspection: 'Oględziny pojazdu',
  estimate: 'Ocena i kosztorys',
  approval: 'Zatwierdzenie kosztorysu',
  liability: 'Odpowiedzialność ubezpieczyciela',
  parts: 'Części zamienne',
  release: 'Wydanie auta',
};

function ClaimDetails({ claim, me, onSaved }: { claim: ClaimView; me: User; onSaved: () => void }) {
  const [editing, setEditing] = useState<Editing | null>(null);
  // Remounts the timeline so that it shows the change just made.
  const [version, setVersion] = useState(0);
  // A form keeps the claim it was opened with, so that a reload cannot make outdated values look new.
  const [opened, setOpened] = useState(claim);
  const open = (next: Editing) => {
    setOpened(claim);
    setEditing(next);
  };
  // Also reloads after cancelling, because the save may have been refused as outdated.
  const close = () => {
    setEditing(null);
    setVersion((current) => current + 1);
    onSaved();
  };
  const form = { claim: opened, onClose: close, onSaved: close };

  return (
    <main>
      <Link to="/szkody">← Lista szkód</Link>
      <div className="page-header">
        <h1>
          {claim.registrationNumber} · {claim.make} {claim.model}
        </h1>
        <button type="button" onClick={() => open('details')}>Edytuj dane</button>
      </div>
      <dl className="details">
        <div><dt>Numer szkody</dt><dd>{claim.claimNumber}</dd></div>
        <div>
          <dt>Doradca</dt>
          <dd>
            {claim.assigneeName}{' '}
            {me.role === 'manager' && (
              <button type="button" className="link" onClick={() => open('assignee')}>Zmień</button>
            )}
          </dd>
        </div>
        <div><dt>Utworzył(a)</dt><dd>{claim.authorName}</dd></div>
        <div><dt>Data utworzenia</dt><dd>{formatDateTime(claim.createdAt)}</dd></div>
        <div><dt>Numer wewnętrzny</dt><dd>{claim.id}</dd></div>
      </dl>

      {claim.releasedOn ? (
        <div className="note note-success page-header">
          <p>Szkoda zamknięta. Auto wydane {formatDate(claim.releasedOn)}.</p>
          <button type="button" onClick={() => open('release')}>Popraw lub otwórz ponownie</button>
        </div>
      ) : (
        <div>
          <button type="button" onClick={() => open('release')}>Wydaj auto i zamknij szkodę</button>
        </div>
      )}

      <div className="panels">
        <section className="panel">
          <h2>Oględziny pojazdu</h2>
          <InspectionStatus claim={claim} />
          <button type="button" onClick={() => open('inspection')}>Zapisz oględziny</button>
        </section>
        <section className="panel">
          <h2>Ocena techniczna i kosztorys</h2>
          <DeadlineStatus deadline={claim.assessmentDeadline} closed={claim.releasedOn !== null} />
          <p>
            {claim.estimateCreatedAt
              ? `Sporządzono ${formatDateTime(claim.estimateCreatedAt)}`
              : 'Jeszcze nie sporządzono.'}
          </p>
          {claim.estimateCreatedAt && (
            <dl className="values">
              {estimateFields.map((field) => (
                <div key={field}>
                  <dt>{estimateLabels[field]}</dt>
                  <dd>{formatEstimate(field, claim[field])}</dd>
                </div>
              ))}
            </dl>
          )}
          <button type="button" onClick={() => open('estimate')}>
            {claim.estimateCreatedAt ? 'Popraw kosztorys' : 'Zapisz sporządzenie'}
          </button>
        </section>
        <ApprovalPanel claim={claim} onEdit={() => open('approval')} />
        <LiabilityPanel claim={claim} onEdit={() => open('liability')} />
        <PartsPanel claim={claim} onEdit={() => open('parts')} />
      </div>

      <RepairOrdersPanel claim={claim} onEdit={(order) => open({ order })} />

      <DocumentsPanel
        claimId={claim.id}
        onSaved={() => {
          setVersion((current) => current + 1);
          onSaved();
        }}
      />

      <Timeline key={version} claimId={claim.id} />

      {editing && (
        <Dialog
          title={
            typeof editing === 'string'
              ? titles[editing]
              : editing.order
                ? 'Popraw zlecenie naprawy'
                : 'Nowe zlecenie naprawy'
          }
          onClose={close}
        >
          {editing === 'details' && <EditForm {...form} />}
          {editing === 'assignee' && <AssignForm {...form} />}
          {editing === 'inspection' && <InspectionForm {...form} />}
          {editing === 'estimate' && <EstimateForm {...form} />}
          {editing === 'approval' && <ApprovalForm {...form} />}
          {editing === 'liability' && <LiabilityForm {...form} />}
          {editing === 'parts' && <PartsForm {...form} />}
          {editing === 'release' && <ReleaseForm {...form} />}
          {typeof editing === 'object' && <RepairOrderForm {...form} order={editing.order} />}
        </Dialog>
      )}
    </main>
  );
}

export function ClaimPage({ me }: { me: User }) {
  const { id = '' } = useParams();
  const { data, error, reload } = useLoad<{ claim: ClaimView }>(`/claims/${encodeURIComponent(id)}`);
  if (!data) {
    return (
      <main>
        <Link to="/szkody">← Lista szkód</Link>
        <LoadState data={data} error={error} onRetry={reload} />
      </main>
    );
  }
  return <ClaimDetails key={data.claim.id} claim={data.claim} me={me} onSaved={() => void reload()} />;
}
