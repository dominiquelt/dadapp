// The steps after the estimate: approval, the insurer's liability, parts and repair orders.
import { useState } from 'react';
import type { ClaimView, TimelineEntry } from '../server/claims.ts';
import {
  type ApprovalStatus,
  approvalStatuses,
  liabilityStatuses,
  partsStatuses,
  type RepairOrder,
  repairOrderStatuses,
} from '../server/statuses.ts';
import { toWarsaw } from '../server/warsaw.ts';
import { api } from './api.ts';
import { DeadlineStatus, formatDate } from './deadline.tsx';
import { Buttons, ErrorNote, Field, Select, TextArea, useSubmit } from './form.tsx';
import {
  activeOrders,
  approvalNames,
  liabilityNames,
  partsNames,
  repairOrderNames,
} from './statuses.ts';

type FormProps = { claim: ClaimView; onSaved: (claim: ClaimView) => void; onClose: () => void };

const today = () => toWarsaw(Date.now()).date;

async function send(method: string, path: string, body: object, version?: number) {
  return (await api<{ claim: ClaimView }>(method, path, body, version)).claim;
}

function StatusSelect<T extends string>({
  statuses,
  names,
  value,
  onValue,
}: {
  statuses: readonly T[];
  names: Record<T, string>;
  value: T;
  onValue: (value: T) => void;
}) {
  return (
    <Select label="Status" value={value} onValue={(next) => onValue(next as T)}>
      {statuses.map((status) => <option key={status} value={status}>{names[status]}</option>)}
    </Select>
  );
}

const approvalTones: Record<ApprovalStatus, string> = {
  not_submitted: '',
  awaiting: '',
  approved: ' badge-done',
  rejected: ' badge-overdue',
  needs_correction: ' badge-soon',
};

const ApprovalBadge = ({ status }: { status: ApprovalStatus }) => (
  <span className={`badge${approvalTones[status]}`}>{approvalNames[status]}</span>
);

/** The approval status in lists. Says nothing until there is an estimate. */
export function ApprovalNote({ claim }: { claim: ClaimView }) {
  if (!claim.estimateCreatedAt) return null;
  return (
    <div>
      <ApprovalBadge status={claim.approvalStatus} />
    </div>
  );
}

/** Liability, parts and repair orders in one cell of the claim list. */
export function NextSteps({ claim }: { claim: ClaimView }) {
  const orders = activeOrders(claim);
  return (
    <div>
      <div>Odpowiedzialność: {liabilityNames[claim.liabilityStatus]}</div>
      <div>Części: {partsNames[claim.partsStatus]}</div>
      <div>
        Zlecenie: {orders.length === 0 ? 'brak' : orders.map((order) => repairOrderNames[order.status]).join(', ')}
      </div>
    </div>
  );
}

export function ApprovalPanel({ claim, onEdit }: { claim: ClaimView; onEdit: () => void }) {
  return (
    <section className="panel">
      <h2>Zatwierdzenie kosztorysu</h2>
      {claim.approvalDeadline ? (
        <>
          <div>
            <ApprovalBadge status={claim.approvalStatus} />
          </div>
          <DeadlineStatus deadline={claim.approvalDeadline} closed={claim.releasedOn !== null} />
          {claim.estimateApprovedOn && <p>Zatwierdzono {formatDate(claim.estimateApprovedOn)}</p>}
          {claim.approvalNotes && <p className="note-text">{claim.approvalNotes}</p>}
          <button type="button" onClick={onEdit}>Zmień status</button>
        </>
      ) : (
        <p className="muted">Termin 7 dni zacznie się po sporządzeniu kosztorysu.</p>
      )}
    </section>
  );
}

export function ApprovalForm({ claim, onSaved, onClose }: FormProps) {
  const [status, setStatus] = useState(claim.approvalStatus);
  const [approvedOn, setApprovedOn] = useState(() => claim.estimateApprovedOn ?? today());
  const [notes, setNotes] = useState(claim.approvalNotes);
  const { submit, pending, error, fields } = useSubmit(async () => {
    const body = { status, approvedOn: status === 'approved' ? approvedOn || null : null, notes };
    onSaved(await send('PUT', `/claims/${claim.id}/approval`, body, claim.version));
  });
  return (
    <form onSubmit={submit} noValidate>
      <ErrorNote error={error} />
      <StatusSelect statuses={approvalStatuses} names={approvalNames} value={status} onValue={setStatus} />
      {status === 'approved' && (
        <Field
          label="Data zatwierdzenia"
          type="date"
          value={approvedOn}
          onValue={setApprovedOn}
          error={fields.approvedOn}
        />
      )}
      <TextArea label="Uwagi" value={notes} onValue={setNotes} error={fields.notes} />
      <Buttons pending={pending} label="Zapisz" onClose={onClose} />
    </form>
  );
}

export function LiabilityPanel({ claim, onEdit }: { claim: ClaimView; onEdit: () => void }) {
  return (
    <section className="panel">
      <h2>Odpowiedzialność ubezpieczyciela</h2>
      <div>
        <span className="badge">{liabilityNames[claim.liabilityStatus]}</span>
      </div>
      <dl className="values">
        <div>
          <dt>Zapytanie wysłano</dt>
          <dd>{claim.liabilityInquiryOn ? formatDate(claim.liabilityInquiryOn) : '—'}</dd>
        </div>
        <div>
          <dt>Odpowiedź otrzymano</dt>
          <dd>{claim.liabilityAnsweredOn ? formatDate(claim.liabilityAnsweredOn) : '—'}</dd>
        </div>
      </dl>
      <button type="button" onClick={onEdit}>Zmień status</button>
    </section>
  );
}

export function LiabilityForm({ claim, onSaved, onClose }: FormProps) {
  const [status, setStatus] = useState(claim.liabilityStatus);
  const [inquiryOn, setInquiryOn] = useState(claim.liabilityInquiryOn ?? '');
  const [answeredOn, setAnsweredOn] = useState(() => claim.liabilityAnsweredOn ?? today());
  const answered = status === 'confirmed' || status === 'denied';
  const { submit, pending, error, fields } = useSubmit(async () => {
    const body = {
      status,
      inquiryOn: inquiryOn || null,
      answeredOn: answered ? answeredOn || null : null,
    };
    onSaved(await send('PUT', `/claims/${claim.id}/liability`, body, claim.version));
  });
  return (
    <form onSubmit={submit} noValidate>
      <ErrorNote error={error} />
      <StatusSelect statuses={liabilityStatuses} names={liabilityNames} value={status} onValue={setStatus} />
      {status !== 'not_requested' && (
        <Field
          label="Data wysłania zapytania"
          type="date"
          value={inquiryOn}
          onValue={setInquiryOn}
          error={fields.inquiryOn}
        />
      )}
      {answered && (
        <Field
          label="Data odpowiedzi ubezpieczyciela"
          type="date"
          value={answeredOn}
          onValue={setAnsweredOn}
          error={fields.answeredOn}
        />
      )}
      <Buttons pending={pending} label="Zapisz" onClose={onClose} />
    </form>
  );
}

export function PartsPanel({ claim, onEdit }: { claim: ClaimView; onEdit: () => void }) {
  return (
    <section className="panel">
      <h2>Części zamienne</h2>
      <div>
        <span className="badge">{partsNames[claim.partsStatus]}</span>
      </div>
      {claim.partsOrderedOn && <p>Zamówiono {formatDate(claim.partsOrderedOn)}</p>}
      {claim.partsNotes && <p className="note-text">{claim.partsNotes}</p>}
      <button type="button" onClick={onEdit}>Zmień status</button>
    </section>
  );
}

export function PartsForm({ claim, onSaved, onClose }: FormProps) {
  const [status, setStatus] = useState(claim.partsStatus);
  const [orderedOn, setOrderedOn] = useState(() => claim.partsOrderedOn ?? today());
  const [notes, setNotes] = useState(claim.partsNotes);
  const { submit, pending, error, fields } = useSubmit(async () => {
    const body = { status, orderedOn: status === 'not_ordered' ? null : orderedOn || null, notes };
    onSaved(await send('PUT', `/claims/${claim.id}/parts`, body, claim.version));
  });
  return (
    <form onSubmit={submit} noValidate>
      <ErrorNote error={error} />
      <StatusSelect statuses={partsStatuses} names={partsNames} value={status} onValue={setStatus} />
      {status !== 'not_ordered' && (
        <Field
          label="Data zamówienia"
          type="date"
          value={orderedOn}
          onValue={setOrderedOn}
          error={fields.orderedOn}
        />
      )}
      <TextArea label="Uwagi" value={notes} onValue={setNotes} error={fields.notes} />
      <Buttons pending={pending} label="Zapisz" onClose={onClose} />
    </form>
  );
}

export function RepairOrdersPanel({
  claim,
  onEdit,
}: {
  claim: ClaimView;
  onEdit: (order: RepairOrder | null) => void;
}) {
  return (
    <section className="panel">
      <h2>Zlecenia naprawy</h2>
      {claim.repairOrders.length === 0 && <p className="muted">Nie ma jeszcze zlecenia naprawy.</p>}
      {claim.repairOrders.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">Data utworzenia</th>
              <th scope="col">Status</th>
              <th scope="col">Uwagi</th>
              <th scope="col"><span className="visually-hidden">Czynności</span></th>
            </tr>
          </thead>
          <tbody>
            {claim.repairOrders.map((order) => (
              <tr key={order.id}>
                <th scope="row">{formatDate(order.createdOn)}</th>
                <td data-label="Status">{repairOrderNames[order.status]}</td>
                <td data-label="Uwagi" className="note-text">{order.notes || '—'}</td>
                <td className="row-actions">
                  <button type="button" className="link" onClick={() => onEdit(order)}>Popraw</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div>
        <button type="button" onClick={() => onEdit(null)}>Dodaj zlecenie naprawy</button>
      </div>
    </section>
  );
}

export function RepairOrderForm({ claim, order, onSaved, onClose }: FormProps & { order: RepairOrder | null }) {
  const [createdOn, setCreatedOn] = useState(() => order?.createdOn ?? today());
  const [status, setStatus] = useState(order?.status ?? 'open');
  const [notes, setNotes] = useState(order?.notes ?? '');
  const { submit, pending, error, fields } = useSubmit(async () => {
    const path = `/claims/${claim.id}/repair-orders`;
    const body = { createdOn, status, notes };
    onSaved(await (order ? send('PUT', `${path}/${order.id}`, body, claim.version) : send('POST', path, body)));
  });
  return (
    <form onSubmit={submit} noValidate>
      <ErrorNote error={error} />
      <Field
        label="Data utworzenia zlecenia"
        type="date"
        value={createdOn}
        onValue={setCreatedOn}
        error={fields.createdOn}
      />
      <StatusSelect statuses={repairOrderStatuses} names={repairOrderNames} value={status} onValue={setStatus} />
      <TextArea label="Uwagi" value={notes} onValue={setNotes} error={fields.notes} />
      <Buttons pending={pending} label="Zapisz" onClose={onClose} />
    </form>
  );
}

type Change = { from: unknown; to: unknown } | undefined;

function statusLine<T extends string>(label: string, change: Change, names: Record<T, string>) {
  if (!change) return [];
  const name = (value: unknown) => names[value as T];
  return change.from
    ? [`${label}: ${name(change.from)} → ${name(change.to)}`]
    : [`${label}: ${name(change.to)}`];
}

const day = (value: unknown) => (value ? formatDate(String(value)) : 'brak');

function dateLine(label: string, change: Change) {
  if (!change) return [];
  return change.from
    ? [`${label}: ${day(change.from)} → ${day(change.to)}`]
    : [`${label}: ${day(change.to)}`];
}

const noteLine = (change: Change) => (change ? [`Uwagi: ${change.to || 'usunięto'}`] : []);

/** History lines for the steps in this file; null for any other entry. */
export function describeProcess(action: string, changes: TimelineEntry['changes']): string[] | null {
  if (action === 'approval') {
    return [
      ...statusLine('Status zatwierdzenia', changes.approvalStatus, approvalNames),
      ...dateLine('Data zatwierdzenia', changes.estimateApprovedOn),
      ...noteLine(changes.approvalNotes),
    ];
  }
  if (action === 'liability') {
    return [
      ...statusLine('Odpowiedzialność', changes.liabilityStatus, liabilityNames),
      ...dateLine('Data zapytania', changes.liabilityInquiryOn),
      ...dateLine('Data odpowiedzi', changes.liabilityAnsweredOn),
    ];
  }
  if (action === 'parts') {
    return [
      ...statusLine('Części', changes.partsStatus, partsNames),
      ...dateLine('Data zamówienia', changes.partsOrderedOn),
      ...noteLine(changes.partsNotes),
    ];
  }
  if (action === 'repair_order') {
    return [
      changes.repairOrder?.from ? 'Poprawiono zlecenie naprawy' : 'Utworzono zlecenie naprawy',
      ...dateLine('Data zlecenia', changes.repairOrderDate),
      ...statusLine('Status zlecenia', changes.repairOrderStatus, repairOrderNames),
      ...noteLine(changes.notes),
    ];
  }
  return null;
}
