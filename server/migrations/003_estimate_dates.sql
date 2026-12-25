-- The two events the claim deadlines depend on. Recording the estimate completes the technical
-- assessment (48-hour deadline) and starts the 7-day approval deadline.
ALTER TABLE claims ADD COLUMN estimate_created_at TEXT;
-- A calendar day in Warsaw (YYYY-MM-DD), as written on the insurer's approval.
ALTER TABLE claims ADD COLUMN estimate_approved_on TEXT
  CHECK (estimate_approved_on IS date(estimate_approved_on))
  CHECK (estimate_approved_on IS NULL OR estimate_created_at IS NOT NULL);
