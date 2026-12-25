# Working in this repository

- Interface text is Polish; code, comments and docs are English. The API returns error codes, and
  `web/messages.ts` holds their Polish wording. Add a message there for every new code.
- Checks: `npm run lint`, `npm run build`, `npm test`.

## Permissions

- `server/app.ts` requires a session for everything under `/api` except login. Add new routes after
  `requireOwnPassword`.
- Anything belonging to a claim must be loaded through `findAccessibleClaim` in `server/claims.ts`.
  Add each new route to the list in `test/security.test.ts`, which tries it as another advisor.
- Managers create, see and edit all claims, and assign advisors. Advisors create claims on their own,
  with no manager involved, and see and edit claims they created or are assigned to. Claims they
  cannot see return 404.
- Accounts are deactivated, never deleted. At least one active manager must remain.

## Data

- Change the schema with a new numbered file in `server/migrations/`. Never edit one already merged.
- Timestamps are ISO 8601 UTC in the database, and are shown in Europe/Warsaw time.
- Deadlines count Saturdays but skip Sundays and every date in the `holidays` table (Europe/Warsaw
  days): 48 hours from claim creation for the assessment, 7 days from estimate creation for the
  approval. Never hardcode holidays. The table is filled up to 2035; a deadline in a year with no
  entries must show a warning to managers, not silently ignore holidays.
- Every change to a user or claim calls `recordAudit` in the same transaction. The audit log is
  append-only and must never contain passwords.
- A form that overwrites part of a claim sends the `version` it was opened with, and the server calls
  `assertUnchanged` in the same transaction, so that it cannot undo someone else's change.
- `claim_number` is the insurer's number and may repeat; `id` identifies the claim.
