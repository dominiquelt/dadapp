import { useState } from 'react';
import { Link, useParams } from 'react-router';
import type { ClaimView, TimelineEntry } from '../server/claims.ts';
import type { User } from '../server/users.ts';
import { toWarsaw } from '../server/warsaw.ts';
import { api } from './api.ts';
import { AdvisorSelect, ClaimInputs } from './claims.tsx';
import { DeadlineStatus, formatDate, formatDateTime } from './deadline.tsx';
import { Dialog, ErrorNote, Field, LoadState, SubmitButton, useLoad, useSubmit } from './form.tsx';

type Saved = (claim: ClaimView) => void;
type FormProps = { claim: ClaimView; onSaved: Saved; onClose: () => void };

function Buttons({ pending, label, onClose }: { pending: boolean; label: string; onClose: () => void }) {
  return (
    <div className="actions">
      <SubmitButton pending={pending}>{label}</SubmitButton>
      <button type="button" onClick={onClose}>Anuluj</button>
    </div>
  );
}

function EditForm({ claim, onSaved, onClose }: FormProps) {
  const [value, setValue] = useState({
    claimNumber: claim.claimNumber,
    registrationNumber: claim.registrationNumber,
    make: claim.make,
    model: claim.model,
  });
  const { submit, pending, error, fields } = useSubmit(async () => {
    onSaved((await api<{ claim: ClaimView }>('PATCH', `/claims/${claim.id}`, value)).claim);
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
    onSaved((await api<{ claim: ClaimView }>('PUT', path, { assigneeId: Number(assigneeId) })).claim);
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

/** Records or corrects the date of the estimate or of its approval; can also remove it. */
function EventForm({ claim, onSaved, onClose, event }: FormProps & { event: 'estimate' | 'approval' }) {
  const estimate = event === 'estimate';
  const recorded = estimate ? claim.estimateCreatedAt : claim.estimateApprovedOn;
  const [value, setValue] = useState(() => {
    if (!estimate) return claim.estimateApprovedOn ?? toWarsaw(Date.now()).date;
    return inputDateTime(claim.estimateCreatedAt ?? Date.now());
  });
  const save = async (next: string | null) => {
    const body = estimate ? { createdAt: next } : { approvedOn: next };
    onSaved((await api<{ claim: ClaimView }>('PUT', `/claims/${claim.id}/${event}`, body)).claim);
  };
  const saving = useSubmit(() => save(value));
  const removing = useSubmit(() => save(null));

  return (
    <form onSubmit={saving.submit} noValidate>
      <ErrorNote error={saving.error ?? removing.error} />
      <Field
        label={estimate ? 'Data i godzina sporządzenia' : 'Data zatwierdzenia'}
        type={estimate ? 'datetime-local' : 'date'}
        hint={estimate ? 'Czas polski. Od tego dnia liczy się 7 dni na zatwierdzenie.' : undefined}
        value={value}
        onValue={setValue}
        error={estimate ? saving.fields.createdAt : saving.fields.approvedOn}
      />
      <Buttons pending={saving.pending} label="Zapisz" onClose={onClose} />
      {recorded && (
        <button type="button" className="link" disabled={removing.pending} onClick={() => void removing.submit()}>
          {estimate ? 'Usuń kosztorys (zapisany przez pomyłkę)' : 'Usuń zatwierdzenie (zapisane przez pomyłkę)'}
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

function describe({ action, changes }: TimelineEntry): string[] {
  const { assigneeId, estimateCreatedAt, estimateApprovedOn } = changes;
  if (action === 'created') return ['Utworzono szkodę'];
  if (action === 'assigned' && assigneeId) {
    return [`Zmieniono doradcę: ${assigneeId.from} → ${assigneeId.to}`];
  }
  if (action === 'estimate' && estimateCreatedAt) {
    const { from, to } = estimateCreatedAt;
    if (!to) return ['Usunięto kosztorys'];
    const verb = from ? 'Poprawiono datę kosztorysu' : 'Sporządzono ocenę i kosztorys';
    return [`${verb}: ${formatDateTime(to)}`];
  }
  if (action === 'approval' && estimateApprovedOn) {
    const { from, to } = estimateApprovedOn;
    if (!to) return ['Usunięto zatwierdzenie kosztorysu'];
    const verb = from ? 'Poprawiono datę zatwierdzenia' : 'Kosztorys zatwierdzony';
    return [`${verb}: ${formatDate(to)}`];
  }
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
              {describe(entry).map((line) => <p key={line}>{line}</p>)}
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

type Editing = 'details' | 'assignee' | 'estimate' | 'approval';

const titles: Record<Editing, string> = {
  details: 'Dane szkody',
  assignee: 'Przydziel doradcę',
  estimate: 'Ocena i kosztorys',
  approval: 'Zatwierdzenie kosztorysu',
};

function ClaimDetails({ claim, me, onSaved }: { claim: ClaimView; me: User; onSaved: () => void }) {
  const [editing, setEditing] = useState<Editing | null>(null);
  // Remounts the timeline so that it shows the change just made.
  const [version, setVersion] = useState(0);
  const close = () => setEditing(null);
  const form = {
    claim,
    onClose: close,
    onSaved: () => {
      close();
      setVersion((current) => current + 1);
      onSaved();
    },
  };

  return (
    <main>
      <Link to="/szkody">← Lista szkód</Link>
      <div className="page-header">
        <h1>
          {claim.registrationNumber} · {claim.make} {claim.model}
        </h1>
        <button type="button" onClick={() => setEditing('details')}>Edytuj dane</button>
      </div>
      <dl className="details">
        <div><dt>Numer szkody</dt><dd>{claim.claimNumber}</dd></div>
        <div>
          <dt>Doradca</dt>
          <dd>
            {claim.assigneeName}{' '}
            {me.role === 'manager' && (
              <button type="button" className="link" onClick={() => setEditing('assignee')}>Zmień</button>
            )}
          </dd>
        </div>
        <div><dt>Utworzył(a)</dt><dd>{claim.authorName}</dd></div>
        <div><dt>Data utworzenia</dt><dd>{formatDateTime(claim.createdAt)}</dd></div>
        <div><dt>Numer wewnętrzny</dt><dd>{claim.id}</dd></div>
      </dl>

      <div className="panels">
        <section className="panel">
          <h2>Ocena techniczna i kosztorys</h2>
          <DeadlineStatus deadline={claim.assessmentDeadline} />
          <p>
            {claim.estimateCreatedAt
              ? `Sporządzono ${formatDateTime(claim.estimateCreatedAt)}`
              : 'Jeszcze nie sporządzono.'}
          </p>
          <button type="button" onClick={() => setEditing('estimate')}>
            {claim.estimateCreatedAt ? 'Popraw datę' : 'Zapisz sporządzenie'}
          </button>
        </section>
        <section className="panel">
          <h2>Zatwierdzenie kosztorysu</h2>
          {claim.approvalDeadline ? (
            <>
              <DeadlineStatus deadline={claim.approvalDeadline} />
              <p>
                {claim.estimateApprovedOn
                  ? `Zatwierdzono ${formatDate(claim.estimateApprovedOn)}`
                  : 'Jeszcze nie zatwierdzono.'}
              </p>
              <button type="button" onClick={() => setEditing('approval')}>
                {claim.estimateApprovedOn ? 'Popraw datę' : 'Zapisz zatwierdzenie'}
              </button>
            </>
          ) : (
            <p className="muted">Termin 7 dni zacznie się po sporządzeniu kosztorysu.</p>
          )}
        </section>
      </div>

      <Timeline key={version} claimId={claim.id} />

      {editing && (
        <Dialog title={titles[editing]} onClose={close}>
          {editing === 'details' && <EditForm {...form} />}
          {editing === 'assignee' && <AssignForm {...form} />}
          {(editing === 'estimate' || editing === 'approval') && <EventForm {...form} event={editing} />}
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
