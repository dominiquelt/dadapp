// The values typed in from a repair estimate. No Node imports: the web app uses this too.

export const estimateFields = [
  'totalNet',
  'bodyworkHours',
  'paintingHours',
  'paintingMaterialsCost',
  'partsCost',
] as const;
export type EstimateField = (typeof estimateFields)[number];
/** Money in złoty and time in hours, both to two decimal places. Null when not entered. */
export type EstimateValues = Record<EstimateField, number | null>;
