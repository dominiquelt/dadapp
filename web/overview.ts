// Stages, filtering and sorting of claims for the dashboard and the claim list. The server already
// limits which claims a user receives, so this only narrows what they may see anyway. No React or
// Node imports, so it can be tested directly.
import type { ClaimView } from '../server/claims.ts';
import { deadlineState } from '../server/deadline-state.ts';
import { addDays, toWarsaw } from '../server/warsaw.ts';
import { approvalParams, liabilityParams, orderParams, partsParams } from './statuses.ts';

/** The first step still outstanding. A closed claim has none. */
export type Stage = 'assessment' | 'approval' | 'approved' | 'closed';

export const stageNames: Record<Stage, string> = {
  assessment: 'Czeka na ocenę i kosztorys',
  approval: 'Czeka na zatwierdzenie',
  approved: 'Kosztorys zatwierdzony',
  closed: 'Zamknięta',
};

export function stageOf(claim: ClaimView): Stage {
  if (claim.releasedOn) return 'closed';
  if (!claim.estimateCreatedAt) return 'assessment';
  return claim.estimateApprovedOn ? 'approved' : 'approval';
}

/** The deadline that is still running or missed, or null when nothing is outstanding. */
export function openDeadline(claim: ClaimView) {
  const stage = stageOf(claim);
  if (stage === 'assessment') return claim.assessmentDeadline;
  return stage === 'approval' ? claim.approvalDeadline : null;
}

export type Urgency = 'overdue' | 'soon' | 'open';

export function urgencyOf(claim: ClaimView, now: number): Urgency | null {
  const deadline = openDeadline(claim);
  return deadline && (deadlineState(deadline, now) as Urgency);
}

/** The first Warsaw day of the "new claims" window: today and the six days before it. */
export const newSince = (now: number) => addDays(toWarsaw(now).date, -6);

// Keys are the names used in the page address, so that a filtered list can be linked to.
export const filterKeys = [
  'numer',
  'rejestracja',
  'pojazd',
  'doradca',
  'od',
  'do',
  'etap',
  'termin',
  'ogledziny',
  'dokumenty',
  'zatwierdzenie',
  'odpowiedzialnosc',
  'czesci',
  'zlecenie',
  'stan',
] as const;
export type Filters = Partial<Record<(typeof filterKeys)[number], string>>;

export const urgencyParams: Record<string, Urgency> = { po: 'overdue', blisko: 'soon', w: 'open' };
export const stageParams: Record<string, Stage> = {
  ocena: 'assessment',
  zatwierdzenie: 'approval',
  zatwierdzone: 'approved',
};

/** Lists show open claims unless the address asks for something else. */
function inState({ releasedOn }: ClaimView, stan: string | undefined) {
  if (stan === 'wszystkie') return true;
  return stan === 'zamkniete' ? releasedOn !== null : releasedOn === null;
}

const fold = (value: string) => value.toLocaleLowerCase('pl');
const squash = (value: string) => fold(value).replace(/\s+/g, '');

function documentsParam({ documents }: ClaimView) {
  if (documents.required === 0) return 'niewybrane';
  return documents.missing.length > 0 ? 'braki' : 'komplet';
}

const matches = (
  params: Record<string, { match: (claim: ClaimView) => boolean }>,
  value: string | undefined,
  claim: ClaimView,
) => !value || (Object.hasOwn(params, value) && params[value]!.match(claim));

export function filterClaims(claims: ClaimView[], filters: Filters, now: number): ClaimView[] {
  const { numer, rejestracja, pojazd, doradca, od, etap, termin, ogledziny, dokumenty } = filters;
  const to = filters.do;
  const words = fold(pojazd ?? '').split(/\s+/).filter(Boolean);
  return claims.filter((claim) => {
    const created = toWarsaw(claim.createdAt).date;
    const vehicle = fold(`${claim.make} ${claim.model}`);
    return (
      inState(claim, filters.stan) &&
      (!numer || squash(claim.claimNumber).includes(squash(numer))) &&
      (!rejestracja || squash(claim.registrationNumber).includes(squash(rejestracja))) &&
      words.every((word) => vehicle.includes(word)) &&
      (!doradca || String(claim.assigneeId) === doradca) &&
      (!od || created >= od) &&
      (!to || created <= to) &&
      (!etap || stageOf(claim) === stageParams[etap]) &&
      (!termin || urgencyOf(claim, now) === urgencyParams[termin]) &&
      (!ogledziny || ogledziny === (claim.inspectionDone ? 'wykonane' : 'czeka')) &&
      (!dokumenty || dokumenty === documentsParam(claim)) &&
      matches(approvalParams, filters.zatwierdzenie, claim) &&
      matches(liabilityParams, filters.odpowiedzialnosc, claim) &&
      matches(partsParams, filters.czesci, claim) &&
      matches(orderParams, filters.zlecenie, claim)
    );
  });
}

export const sortNames = {
  termin: 'Najbliższy termin',
  najnowsze: 'Od najnowszych',
  najstarsze: 'Od najstarszych',
  numer: 'Numer szkody',
  rejestracja: 'Numer rejestracyjny',
  pojazd: 'Marka i model',
  doradca: 'Doradca',
  etap: 'Etap',
};
export type Sort = keyof typeof sortNames;

const collator = new Intl.Collator('pl', { numeric: true, sensitivity: 'base' });
const byText = (read: (claim: ClaimView) => string) => (a: ClaimView, b: ClaimView) =>
  collator.compare(read(a), read(b));
const stageOrder: Stage[] = ['assessment', 'approval', 'approved', 'closed'];
// Claims with nothing outstanding go last.
const due = (claim: ClaimView) => {
  const deadline = openDeadline(claim);
  return deadline ? Date.parse(deadline.dueAt) : Number.MAX_SAFE_INTEGER;
};

const comparators: Record<Sort, (a: ClaimView, b: ClaimView) => number> = {
  termin: (a, b) => due(a) - due(b),
  najnowsze: (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  najstarsze: (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  numer: byText((claim) => claim.claimNumber),
  rejestracja: byText((claim) => claim.registrationNumber),
  pojazd: byText((claim) => `${claim.make} ${claim.model}`),
  doradca: byText((claim) => claim.assigneeName),
  etap: (a, b) => stageOrder.indexOf(stageOf(a)) - stageOrder.indexOf(stageOf(b)),
};

export const sortClaims = (claims: ClaimView[], sort: Sort) =>
  claims.toSorted((a, b) => comparators[sort](a, b) || b.id - a.id);

export type Counts = Record<
  | 'total'
  | 'recent'
  | 'inspection'
  | 'documents'
  | 'assessment'
  | 'approval'
  | 'overdue'
  | 'soon'
  | 'refused'
  | 'liability'
  | 'partsToOrder'
  | 'partsAwaited'
  | 'orderMissing',
  number
>;

export function countClaims(claims: ClaimView[], now: number): Counts {
  const since = newSince(now);
  const counts = {
    total: 0, recent: 0, inspection: 0, documents: 0, assessment: 0, approval: 0, overdue: 0, soon: 0,
    refused: 0, liability: 0, partsToOrder: 0, partsAwaited: 0, orderMissing: 0,
  };
  // Only open claims are work in progress.
  for (const claim of claims) {
    if (claim.releasedOn) continue;
    counts.total++;
    if (!claim.inspectionDone) counts.inspection++;
    if (claim.documents.missing.length > 0) counts.documents++;
    if (toWarsaw(claim.createdAt).date >= since) counts.recent++;
    const stage = stageOf(claim);
    if (stage === 'assessment' || stage === 'approval') counts[stage]++;
    if (approvalParams['odrzucone-poprawa']!.match(claim)) counts.refused++;
    if (liabilityParams['bez-odpowiedzi']!.match(claim)) counts.liability++;
    if (partsParams['do-zamowienia']!.match(claim)) counts.partsToOrder++;
    if (partsParams['w-drodze']!.match(claim)) counts.partsAwaited++;
    if (orderParams['do-wystawienia']!.match(claim)) counts.orderMissing++;
    const urgency = urgencyOf(claim, now);
    if (urgency === 'overdue' || urgency === 'soon') counts[urgency]++;
  }
  return counts;
}
