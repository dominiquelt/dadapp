-- All timestamps are ISO 8601 UTC strings written by the application (new Date().toISOString()).

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('manager', 'advisor')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  must_change_password INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0, 1)),
  created_at TEXT NOT NULL
) STRICT;

-- Only a hash of the session token is stored, so a leaked database does not leak live sessions.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions (user_id);

-- `id` is the internal identifier. `claim_number` is the insurer's number, typed by hand; it is
-- deliberately not unique, because different insurers may issue the same number.
CREATE TABLE claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_number TEXT NOT NULL,
  registration_number TEXT NOT NULL,
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  author_id INTEGER NOT NULL REFERENCES users (id),
  assignee_id INTEGER NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX claims_author ON claims (author_id);
CREATE INDEX claims_assignee ON claims (assignee_id);

-- Deadlines and accountability depend on these columns, so they can never change.
CREATE TRIGGER claims_origin_immutable
BEFORE UPDATE OF id, author_id, created_at ON claims
BEGIN
  SELECT RAISE(ABORT, 'claim id, author and creation date are immutable');
END;

-- `actor_id` is null for changes made from the command line on the server.
-- `changes` is a JSON object: { field: { from, to } }. It must never contain passwords.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  actor_id INTEGER REFERENCES users (id),
  entity_type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  changes TEXT NOT NULL CHECK (json_valid(changes))
) STRICT;
CREATE INDEX audit_log_entity ON audit_log (entity_type, entity_id);

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit log is append-only');
END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit log is append-only');
END;
