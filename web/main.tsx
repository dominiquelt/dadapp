import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, NavLink, Route, Routes } from 'react-router';
import type { User } from '../server/users.ts';
import { AccountPage, FirstPasswordPage } from './account.tsx';
import { api, RequestError, setSignedOutHandler } from './api.ts';
import { ClaimPage } from './claim.tsx';
import { ClaimsPage, NewClaimPage } from './claims.tsx';
import { DashboardPage } from './dashboard.tsx';
import { DocumentTypesPage } from './document-types.tsx';
import { ErrorNote } from './form.tsx';
import { HolidaysPage } from './holidays.tsx';
import { LoginPage } from './login.tsx';
import { message } from './messages.ts';
import './styles.css';
import { UsersPage } from './users.tsx';

function App() {
  // undefined: not known yet; null: signed out
  const [user, setUser] = useState<User | null | undefined>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<RequestError | null>(null);

  const load = useCallback(async () => {
    try {
      setUser((await api<{ user: User }>('GET', '/me')).user);
      setError(null);
    } catch (caught) {
      const failure = caught instanceof RequestError ? caught : new RequestError('internal');
      if (failure.code === 'unauthenticated') setUser(null);
      else setError(failure);
    }
  }, []);

  useEffect(() => {
    // On the first visit there is no session to lose, so only explain it to someone who was signed in.
    setSignedOutHandler(() =>
      setUser((current) => {
        if (current) setNotice(message('unauthenticated'));
        return null;
      }),
    );
    void load();
  }, [load]);

  async function signOut() {
    setError(null);
    try {
      await api('POST', '/logout');
      setNotice('');
      setUser(null);
    } catch (caught) {
      setError(caught instanceof RequestError ? caught : new RequestError('internal'));
    }
  }

  if (user === undefined) {
    return (
      <main className="narrow">
        <ErrorNote error={error} />
        {error ? (
          <button type="button" onClick={() => void load()}>Spróbuj ponownie</button>
        ) : (
          <output className="muted">Wczytywanie…</output>
        )}
      </main>
    );
  }
  if (user === null) return <LoginPage onSignedIn={setUser} notice={notice} />;
  if (user.mustChangePassword) {
    return <FirstPasswordPage user={user} onChanged={setUser} onSignOut={() => void signOut()} />;
  }

  return (
    // The claim filters are kept in the address. Updating it in a transition would move the cursor
    // to the end of a field while the user types in the middle of it.
    <BrowserRouter useTransitions={false}>
      <header className="app-header">
        <span className="brand">Szkody komunikacyjne</span>
        <nav aria-label="Główne menu">
          {user.role === 'manager' && <NavLink to="/pulpit">Pulpit</NavLink>}
          <NavLink to="/szkody">Szkody</NavLink>
          {user.role === 'manager' && <NavLink to="/pracownicy">Pracownicy</NavLink>}
          {user.role === 'manager' && <NavLink to="/dokumenty">Dokumenty</NavLink>}
          {user.role === 'manager' && <NavLink to="/dni-wolne">Dni wolne</NavLink>}
          <NavLink to="/konto">Moje konto</NavLink>
        </nav>
        <span className="who">{user.fullName}</span>
        <button type="button" className="link" onClick={() => void signOut()}>Wyloguj się</button>
      </header>
      <ErrorNote error={error} />
      <Routes>
        {user.role === 'manager' && <Route path="/pulpit" element={<DashboardPage />} />}
        <Route path="/szkody" element={<ClaimsPage me={user} />} />
        <Route path="/szkody/nowa" element={<NewClaimPage me={user} />} />
        <Route path="/szkody/:id" element={<ClaimPage me={user} />} />
        {user.role === 'manager' && <Route path="/dokumenty" element={<DocumentTypesPage />} />}
        {user.role === 'manager' && <Route path="/dni-wolne" element={<HolidaysPage />} />}
        {user.role === 'manager' && (
          <Route path="/pracownicy" element={<UsersPage me={user} onSelfChanged={setUser} />} />
        )}
        <Route path="/konto" element={<AccountPage user={user} onChanged={setUser} />} />
        <Route path="*" element={<Navigate to={user.role === 'manager' ? '/pulpit' : '/szkody'} replace />} />
      </Routes>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
