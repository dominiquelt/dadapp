-- The estimate is approved exactly when `estimate_approved_on` is set, so this column holds only
-- the states before or instead of approval and the two can never disagree. It is ignored once the
-- approval date is set.
ALTER TABLE claims ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'not_submitted'
  CHECK (approval_status IN ('not_submitted', 'awaiting', 'rejected', 'needs_correction'));
ALTER TABLE claims ADD COLUMN approval_notes TEXT NOT NULL DEFAULT '';

-- The insurer's liability, tracked separately from the approval of the estimate.
ALTER TABLE claims ADD COLUMN liability_status TEXT NOT NULL DEFAULT 'not_requested'
  CHECK (liability_status IN ('not_requested', 'inquiry_sent', 'awaiting', 'confirmed', 'denied'));
ALTER TABLE claims ADD COLUMN liability_inquiry_on TEXT
  CHECK (liability_inquiry_on IS date(liability_inquiry_on));
ALTER TABLE claims ADD COLUMN liability_answered_on TEXT
  CHECK (liability_answered_on IS date(liability_answered_on));

ALTER TABLE claims ADD COLUMN parts_status TEXT NOT NULL DEFAULT 'not_ordered'
  CHECK (parts_status IN ('not_ordered', 'ordered', 'partially_received', 'fully_received'));
ALTER TABLE claims ADD COLUMN parts_ordered_on TEXT
  CHECK (parts_ordered_on IS date(parts_ordered_on));
ALTER TABLE claims ADD COLUMN parts_notes TEXT NOT NULL DEFAULT '';

-- A claim may have several repair orders. A mistaken one is cancelled, never deleted.
CREATE TABLE repair_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id INTEGER NOT NULL REFERENCES claims (id),
  created_on TEXT NOT NULL CHECK (created_on IS date(created_on)),
  status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'completed', 'cancelled')),
  notes TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX repair_orders_claim ON repair_orders (claim_id);
