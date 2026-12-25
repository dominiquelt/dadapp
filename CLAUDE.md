# Working in this repository

- Interface text is Polish; code, comments and docs are English. The API returns error codes, and
  `web/messages.ts` holds their Polish wording. Add a message there for every new code.
- Checks: `npm run lint`, `npm run build`, `npm test`.

## Permissions

- `server/app.ts` requires a session for everything under `/api` except login. Add new routes after
  `requireOwnPassword`.
- Anything belonging to a claim must be loaded through `findVisibleClaim` (read) or
  `findEditableClaim` (write) in `server/claims.ts`. Test each new route as another advisor.
- Managers see all claims and assign advisors, but do not edit claim data. Advisors see and edit
  claims they created or are assigned to. Claims they cannot see return 404.
- Accounts are deactivated, never deleted. At least one active manager must remain.

## Data

- Change the schema with a new numbered file in `server/migrations/`. Never edit one already merged.
- Timestamps are ISO 8601 UTC in the database, and are shown in Europe/Warsaw time.
- Deadlines count calendar days: 48 hours from claim creation for the assessment, 7 days from
  estimate creation for the approval.
- Every change to a user or claim calls `recordAudit` in the same transaction. The audit log is
  append-only and must never contain passwords.
- `claim_number` is the insurer's number and may repeat; `id` identifies the claim.
