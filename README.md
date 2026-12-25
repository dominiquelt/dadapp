# dadapp

Claim management for a motor vehicle repair business. The interface is in Polish; code and
documentation are in English.

Built so far: accounts, sign-in and roles; claim list with filtering and sorting, creation, details
and history; the managers' dashboard; the estimate and approval deadlines; the list of non-working
days that managers edit; the vehicle inspection; the checklist of required documents; and the
estimate values; the estimate approval, the insurer's liability, parts orders and repair orders.

## Run it

Needs [Node.js](https://nodejs.org) 22.22 or newer.

```
npm install
npm run build
npm run account -- create-manager you@example.com "Your Name"
npm start
```

`create-manager` prints a one-time password. Open http://localhost:3000, sign in with it and choose
your own. Managers then add everyone else on the "Pracownicy" page.

If a manager forgets their password: `npm run account -- reset-password you@example.com`.

## Deadlines

Monday to Saturday count; Sundays and the dates on the "Dni wolne" page do not (Warsaw time).

- Assessment and estimate, 48 hours: the same clock time two counted days after the claim is
  created. A claim created on a Sunday or holiday has until the end of the second counted day.
- Approval, 7 days: the end of the seventh counted day after the day of the estimate.

Deadlines are calculated when shown, so editing the list also changes those of existing claims.

## Documents, inspection and estimate

Neither documents nor photos are uploaded; the app only records information about them.

- Each claim has its own list of required documents, picked in a multi-select box. Each one is
  received or missing. A document that was not picked is not needed.
- Anyone working on a claim can add a new name. Names that differ only in letter case, Polish
  diacritics, spaces or punctuation count as the same, and are refused.
- Managers rename and withdraw names on the "Dokumenty" page. A withdrawn name cannot be picked, and
  stays on claims that already have it.
- The inspection has a date, which may be a planned one, and a done mark.
- The estimate values are typed in by hand and are all optional. They are sent to
  `PUT /api/claims/:id/estimate` as plain numbers, so a later PDF reader only needs to fill the form.

## Approval, liability, parts and repair orders

- Approval: not sent, awaiting, approved, rejected, needs correction. Only an approved estimate has
  an approval date. The 7-day deadline keeps running until approval, also after a rejection.
  Removing the estimate resets the status.
- Liability is separate from approval: not requested, inquiry sent, awaiting, confirmed, denied,
  with the date of the inquiry and of the insurer's answer. An answer needs no inquiry date.
- Parts: not ordered, ordered, partially received, fully received, with the order date and notes.
- A claim may have several repair orders: open, in progress, completed or cancelled. They are never
  deleted.
- "Parts to order" and "no repair order" on the dashboard count only approved estimates. The claim
  list can also find every claim without parts ordered or without an order.

## Closing a claim

A claim is closed when the car is handed back to the customer: whoever may edit the claim records
that day with "Wydaj auto i zamknij szkodę". Nothing else has to be finished first.

- Closed claims are not counted on the dashboard and have no running or overdue deadlines.
- The claim list shows open claims; "Stan szkody" finds the closed ones.
- A claim closed by mistake can be reopened, which restores its deadlines. Closing, correcting the
  date and reopening are all in the history.

## Develop

Run `npm run dev` (API) and `npm run dev:web` (web app at http://localhost:5173) in two terminals.
Before committing: `npm run lint`, `npm run build` (includes type checking) and `npm test`.

## Stack

| Part | Choice | Why |
|---|---|---|
| Server | Node.js, Hono, Zod | Small; TypeScript runs directly, with no build step |
| Database | SQLite (better-sqlite3) | One file, nothing to install; plenty for one business |
| Web app | React, React Router, Vite | |
| Passwords, tests | Built into Node.js | No extra dependencies |

## When two people edit the same claim

A form that was opened before someone else changed the same part of the claim is refused with
`claim_changed`, instead of silently undoing their change. Different parts of a claim can be edited
at the same time.

## Before real use

None of this is set up yet.

- **Hosting.** One server with Node.js 22.22 or newer and a persistent disk for `data/`. Run a single
  instance under a service that restarts it, using a system account of its own.
- **HTTPS.** Put a reverse proxy in front that keeps the original `Host` header. Sign-in cookies only
  work over HTTPS, except on localhost. Settings are listed in `.env.example`.
- **Limit sign-ins per address** in the proxy, for `POST /api/login`. The app allows 10 wrong
  passwords per account in 15 minutes and limits how many it checks at once. It does not know who is
  asking, so an outsider who knows an email address can keep that account from signing in.
- **Backups.** Automatic, daily, encrypted and stored somewhere other than the server. While the
  server is running, copy the database with `sqlite3 data/app.db ".backup copy.db"`, not by copying
  the file. Restore one as a test before entering real claims, and again from time to time.
- **Disk encryption**, because the database itself is not encrypted.
- **Monitoring** that reports when the app is down, the disk is full or a backup failed.
- **Updates.** Run `npm audit` regularly, and install updates to Node.js and the server. Back up
  before each new version, because it may change the database.
- **Accounts.** Create at least two managers, so that a forgotten password does not need the server.
- **Personal data.** Decide with a data protection adviser how long claims are kept. The app has no
  way to delete a claim, and its history cannot be edited.
