import { Link } from 'react-router';
import type { ClaimView } from '../server/claims.ts';
import type { User } from '../server/users.ts';
import { DeadlineStatus, useNow } from './deadline.tsx';
import { LoadState, useLoad, useRefresh } from './form.tsx';
import { ApprovalNote } from './process.tsx';
import { countClaims, newSince, openDeadline, sortClaims, stageNames, stageOf, urgencyOf } from './overview.ts';

function Tile({ label, value, to, tone }: { label: string; value: number; to: string; tone?: string }) {
  return (
    <li>
      <Link className={`tile${tone && value > 0 ? ` tile-${tone}` : ''}`} to={to}>
        <span className="tile-value">{value}</span>
        <span>{label}</span>
      </Link>
    </li>
  );
}

function Attention({ claims }: { claims: ClaimView[] }) {
  if (claims.length === 0) return <p className="muted">Nic nie jest po terminie ani blisko terminu.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Pojazd</th>
          <th scope="col">Numer szkody</th>
          <th scope="col">Doradca</th>
          <th scope="col">Etap</th>
          <th scope="col">Termin</th>
        </tr>
      </thead>
      <tbody>
        {claims.map((claim) => (
          <tr key={claim.id}>
            <th scope="row">
              <Link to={`/szkody/${claim.id}`}>{claim.registrationNumber}</Link>
              <div className="muted">{claim.make} {claim.model}</div>
            </th>
            <td data-label="Numer szkody">{claim.claimNumber}</td>
            <td data-label="Doradca">{claim.assigneeName}</td>
            <td data-label="Etap">
              {stageNames[stageOf(claim)]}
              <ApprovalNote claim={claim} />
            </td>
            <td data-label="Termin">
              <DeadlineStatus deadline={openDeadline(claim)!} closed={false} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CountCell({ label, value, query, tone = '' }: { label: string; value: number; query: string; tone?: string }) {
  return (
    <td data-label={label}>
      {value > 0 ? <Link className={tone} to={`/szkody?${query}`}>{value}</Link> : <span className="muted">0</span>}
    </td>
  );
}

/** One row per active advisor, plus anyone else who currently holds a claim. */
function Workload({ claims, users, now }: { claims: ClaimView[]; users: User[]; now: number }) {
  const names = new Map(
    users.filter((user) => user.role === 'advisor' && user.isActive).map((user) => [user.id, user.fullName]),
  );
  for (const claim of claims) names.set(claim.assigneeId, claim.assigneeName);
  const rows = [...names]
    .map(([id, name]) => ({
      id,
      name,
      active: users.find((user) => user.id === id)?.isActive ?? true,
      counts: countClaims(claims.filter((claim) => claim.assigneeId === id), now),
    }))
    .toSorted((a, b) => b.counts.overdue - a.counts.overdue || a.name.localeCompare(b.name, 'pl'));
  if (rows.length === 0) return <p className="muted">Nie ma jeszcze doradców.</p>;

  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Doradca</th>
          <th scope="col">Szkody</th>
          <th scope="col">Czeka na oględziny</th>
          <th scope="col">Brakuje dokumentów</th>
          <th scope="col">Czeka na ocenę</th>
          <th scope="col">Czeka na zatwierdzenie</th>
          <th scope="col">Po terminie</th>
          <th scope="col">Termin blisko</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ id, name, active, counts }) => (
          <tr key={id}>
            <th scope="row">{name}{!active && <span className="muted"> (konto wyłączone)</span>}</th>
            <CountCell label="Szkody" value={counts.total} query={`doradca=${id}`} />
            <CountCell label="Czeka na oględziny" value={counts.inspection} query={`doradca=${id}&ogledziny=czeka`} />
            <CountCell label="Brakuje dokumentów" value={counts.documents} query={`doradca=${id}&dokumenty=braki`} />
            <CountCell label="Czeka na ocenę" value={counts.assessment} query={`doradca=${id}&etap=ocena`} />
            <CountCell label="Czeka na zatwierdzenie" value={counts.approval} query={`doradca=${id}&etap=zatwierdzenie`} />
            <CountCell label="Po terminie" value={counts.overdue} query={`doradca=${id}&termin=po`} tone="count-overdue" />
            <CountCell label="Termin blisko" value={counts.soon} query={`doradca=${id}&termin=blisko`} tone="count-soon" />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function DashboardPage() {
  const claims = useLoad<{ claims: ClaimView[] }>('/claims?scope=all');
  const users = useLoad<{ users: User[] }>('/users');
  useRefresh(claims.reload);
  useRefresh(users.reload);
  const now = useNow();

  if (!claims.data || !users.data) {
    return (
      <main>
        <h1>Pulpit</h1>
        <LoadState
          data={claims.data && users.data}
          error={claims.error ?? users.error}
          onRetry={() => {
            void claims.reload();
            void users.reload();
          }}
        />
      </main>
    );
  }

  const open = claims.data.claims.filter((claim) => !claim.releasedOn);
  const counts = countClaims(open, now);
  const urgent = sortClaims(
    open.filter((claim) => ['overdue', 'soon'].includes(urgencyOf(claim, now) ?? '')),
    'termin',
  );
  return (
    <main>
      <div className="page-header">
        <h1>Pulpit</h1>
        <Link className="button primary" to="/szkody/nowa">Nowa szkoda</Link>
      </div>
      <ul className="tiles">
        <Tile label="Po terminie" value={counts.overdue} to="/szkody?termin=po" tone="overdue" />
        <Tile label="Termin w ciągu 24 godz." value={counts.soon} to="/szkody?termin=blisko" tone="soon" />
        <Tile label="Czeka na oględziny" value={counts.inspection} to="/szkody?ogledziny=czeka" />
        <Tile label="Brakuje dokumentów" value={counts.documents} to="/szkody?dokumenty=braki" />
        <Tile label="Czeka na ocenę i kosztorys" value={counts.assessment} to="/szkody?etap=ocena" />
        <Tile label="Czeka na zatwierdzenie" value={counts.approval} to="/szkody?etap=zatwierdzenie" />
        <Tile label="Odrzucone lub do poprawy" value={counts.refused} to="/szkody?zatwierdzenie=odrzucone-poprawa" />
        <Tile label="Czeka na odpowiedzialność ubezpieczyciela" value={counts.liability} to="/szkody?odpowiedzialnosc=bez-odpowiedzi" />
        <Tile label="Zatwierdzone, części niezamówione" value={counts.partsToOrder} to="/szkody?czesci=do-zamowienia" />
        <Tile label="Czeka na części" value={counts.partsAwaited} to="/szkody?czesci=w-drodze" />
        <Tile label="Zatwierdzone, bez zlecenia naprawy" value={counts.orderMissing} to="/szkody?zlecenie=do-wystawienia" />
        <Tile label="Nowe z ostatnich 7 dni" value={counts.recent} to={`/szkody?od=${newSince(now)}&sortuj=najnowsze`} />
        <Tile label="Wszystkie aktywne szkody" value={counts.total} to="/szkody" />
      </ul>
      <section className="section">
        <h2>Wymaga działania</h2>
        <Attention claims={urgent} />
      </section>
      <section className="section">
        <h2>Praca doradców</h2>
        <Workload claims={open} users={users.data.users} now={now} />
      </section>
    </main>
  );
}
