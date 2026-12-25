# dadapp

Claim management for a motor vehicle repair business. The interface is in Polish; code and
documentation are in English.

Built so far: accounts, sign-in and roles; claim list with filtering and sorting, creation, details
and history; the managers' dashboard; the estimate and approval deadlines; and the list of non-working days that managers edit.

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

## Before real use

- Serve it over HTTPS through a reverse proxy that keeps the original `Host` header. Sign-in cookies
  only work over HTTPS, except on localhost. Settings are listed in `.env.example`.
- The server needs a persistent disk for `data/`, and automatic backups, which are not set up yet.
  While the server is running, copy the database with `sqlite3 data/app.db ".backup copy.db"`,
  not by copying the file.
