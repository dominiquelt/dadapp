-- Vehicle inspection. The date may be a planned one until the inspection is marked as done.
ALTER TABLE claims ADD COLUMN inspection_date TEXT
  CHECK (inspection_date IS date(inspection_date));
ALTER TABLE claims ADD COLUMN inspection_done INTEGER NOT NULL DEFAULT 0
  CHECK (inspection_done IN (0, 1))
  CHECK (inspection_done = 0 OR inspection_date IS NOT NULL);

-- Estimate values, as whole hundredths (grosze, or hundredths of an hour) so sums stay exact.
ALTER TABLE claims ADD COLUMN estimate_total_net INTEGER CHECK (estimate_total_net >= 0);
ALTER TABLE claims ADD COLUMN estimate_bodywork_hours INTEGER CHECK (estimate_bodywork_hours >= 0);
ALTER TABLE claims ADD COLUMN estimate_painting_hours INTEGER CHECK (estimate_painting_hours >= 0);
ALTER TABLE claims ADD COLUMN estimate_painting_materials INTEGER
  CHECK (estimate_painting_materials >= 0);
ALTER TABLE claims ADD COLUMN estimate_parts_cost INTEGER CHECK (estimate_parts_cost >= 0);

-- The documents a claim needs, edited by managers. Deactivated, never deleted.
-- The documents themselves are not stored; only whether they have been received.
CREATE TABLE document_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
) STRICT;

-- A claim without a row for a document type is still missing that document.
CREATE TABLE claim_documents (
  claim_id INTEGER NOT NULL REFERENCES claims (id),
  document_type_id INTEGER NOT NULL REFERENCES document_types (id),
  status TEXT NOT NULL CHECK (status IN ('received', 'not_applicable')),
  PRIMARY KEY (claim_id, document_type_id)
) STRICT;
