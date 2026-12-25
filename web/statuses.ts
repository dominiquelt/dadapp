// Polish names of the states after the estimate, and the filters built on them. No React or Node
// imports, so it can be tested directly.
import type { ClaimView } from '../server/claims.ts';
import type {
  ApprovalStatus,
  LiabilityStatus,
  PartsStatus,
  RepairOrderStatus,
} from '../server/statuses.ts';

export const approvalNames: Record<ApprovalStatus, string> = {
  not_submitted: 'Nie wysłano',
  awaiting: 'Czeka na decyzję',
  approved: 'Zatwierdzony',
  rejected: 'Odrzucony',
  needs_correction: 'Wymaga poprawy',
};

export const liabilityNames: Record<LiabilityStatus, string> = {
  not_requested: 'Nie wysłano zapytania',
  inquiry_sent: 'Zapytanie wysłane',
  awaiting: 'Czeka na potwierdzenie',
  confirmed: 'Potwierdzona',
  denied: 'Odmowa',
};

export const partsNames: Record<PartsStatus, string> = {
  not_ordered: 'Niezamówione',
  ordered: 'Zamówione',
  partially_received: 'Częściowo dostarczone',
  fully_received: 'Dostarczone w całości',
};

export const repairOrderNames: Record<RepairOrderStatus, string> = {
  open: 'Utworzone',
  in_progress: 'W realizacji',
  completed: 'Zakończone',
  cancelled: 'Anulowane',
};

/** Keys are the values used in the page address. */
type Params = Record<string, { label: string; match: (claim: ClaimView) => boolean }>;

const approval = (...statuses: ApprovalStatus[]) => (claim: ClaimView) =>
  statuses.includes(claim.approvalStatus);
export const approvalParams: Params = {
  brak: {
    label: approvalNames.not_submitted,
    // Only an estimate can be waiting to be sent.
    match: (claim) => claim.estimateCreatedAt !== null && claim.approvalStatus === 'not_submitted',
  },
  oczekuje: { label: approvalNames.awaiting, match: approval('awaiting') },
  zatwierdzone: { label: approvalNames.approved, match: approval('approved') },
  odrzucone: { label: approvalNames.rejected, match: approval('rejected') },
  poprawa: { label: approvalNames.needs_correction, match: approval('needs_correction') },
  'odrzucone-poprawa': {
    label: 'Odrzucone lub do poprawy',
    match: approval('rejected', 'needs_correction'),
  },
};

const liability = (...statuses: LiabilityStatus[]) => (claim: ClaimView) =>
  statuses.includes(claim.liabilityStatus);
export const liabilityParams: Params = {
  nie: { label: liabilityNames.not_requested, match: liability('not_requested') },
  wyslane: { label: liabilityNames.inquiry_sent, match: liability('inquiry_sent') },
  oczekuje: { label: liabilityNames.awaiting, match: liability('awaiting') },
  potwierdzona: { label: liabilityNames.confirmed, match: liability('confirmed') },
  odmowa: { label: liabilityNames.denied, match: liability('denied') },
  'bez-odpowiedzi': { label: 'Bez odpowiedzi', match: liability('inquiry_sent', 'awaiting') },
};

const parts = (...statuses: PartsStatus[]) => (claim: ClaimView) => statuses.includes(claim.partsStatus);
export const partsParams: Params = {
  niezamowione: { label: partsNames.not_ordered, match: parts('not_ordered') },
  'do-zamowienia': {
    label: 'Niezamówione, kosztorys zatwierdzony',
    match: (claim) => claim.approvalStatus === 'approved' && claim.partsStatus === 'not_ordered',
  },
  'w-drodze': { label: 'Czeka na dostawę', match: parts('ordered', 'partially_received') },
  zamowione: { label: partsNames.ordered, match: parts('ordered') },
  czesciowo: { label: partsNames.partially_received, match: parts('partially_received') },
  dostarczone: { label: partsNames.fully_received, match: parts('fully_received') },
};

/** Cancelled orders count as if they had never been made. */
export const activeOrders = (claim: ClaimView) =>
  claim.repairOrders.filter((order) => order.status !== 'cancelled');

const order = (status: RepairOrderStatus) => (claim: ClaimView) =>
  claim.repairOrders.some((item) => item.status === status);
export const orderParams: Params = {
  brak: { label: 'Brak zlecenia', match: (claim) => activeOrders(claim).length === 0 },
  'do-wystawienia': {
    label: 'Brak zlecenia, kosztorys zatwierdzony',
    match: (claim) => claim.approvalStatus === 'approved' && activeOrders(claim).length === 0,
  },
  utworzone: { label: repairOrderNames.open, match: order('open') },
  realizacja: { label: repairOrderNames.in_progress, match: order('in_progress') },
  zakonczone: { label: repairOrderNames.completed, match: order('completed') },
};
