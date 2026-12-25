// The states of the steps that follow the estimate. No Node imports: the web app uses this too.

export const approvalStatuses = [
  'not_submitted',
  'awaiting',
  'approved',
  'rejected',
  'needs_correction',
] as const;
export type ApprovalStatus = (typeof approvalStatuses)[number];

export const liabilityStatuses = [
  'not_requested',
  'inquiry_sent',
  'awaiting',
  'confirmed',
  'denied',
] as const;
export type LiabilityStatus = (typeof liabilityStatuses)[number];

export const partsStatuses = ['not_ordered', 'ordered', 'partially_received', 'fully_received'] as const;
export type PartsStatus = (typeof partsStatuses)[number];

export const repairOrderStatuses = ['open', 'in_progress', 'completed', 'cancelled'] as const;
export type RepairOrderStatus = (typeof repairOrderStatuses)[number];

export type RepairOrder = {
  id: number;
  createdOn: string;
  status: RepairOrderStatus;
  notes: string;
};
