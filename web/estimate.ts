// Polish labels, formatting and input parsing for estimate values.
import type { EstimateField } from '../server/estimate.ts';

export const estimateLabels: Record<EstimateField, string> = {
  totalNet: 'Wartość naprawy netto (zł)',
  bodyworkHours: 'Robocizna blacharska (godz.)',
  paintingHours: 'Robocizna lakiernicza (godz.)',
  paintingMaterialsCost: 'Materiały lakiernicze (zł)',
  partsCost: 'Części zamienne (zł)',
};

const money = new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN' });
const hours = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 2 });

export function formatEstimate(field: EstimateField, value: number | null) {
  if (value === null) return 'brak';
  return field.endsWith('Hours') ? `${hours.format(value)} godz.` : money.format(value);
}

/** A stored value as it is typed in Poland. */
export const inputAmount = (value: number | null) => (value === null ? '' : String(value).replace('.', ','));

/**
 * Reads "12 345,67" or "12345.67". Empty means no value. Anything else is passed on as typed, so
 * that the server rejects it instead of it being silently dropped.
 */
export function readAmount(input: string): number | string | null {
  const plain = input.replace(/\s/g, '').replace(',', '.');
  if (!plain) return null;
  return /^\d+(\.\d+)?$/.test(plain) ? Number(plain) : input;
}
