import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { Role, User } from '../server/users.ts';
import { api, RequestError } from './api.ts';
import { ErrorNote, Field, SubmitButton, useSubmit } from './form.tsx';
import { roleNames } from './messages.ts';

type View =
  | { kind: 'add' }
  | { kind: 'edit'; user: User }
  | { kind: 'reset'; user: User }
  | { kind: 'password'; user: User; password: string };

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}

function UserForm({
  user,
  isSelf,
  onSaved,
  onClose,
}: {
  user?: User;
  isSelf: boolean;
  onSaved: (user: User, password?: string) => void;
  onClose: () => void;
}) {
  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [role, setRole] = useState<Role>(user?.role ?? 'advisor');
  const [isActive, setIsActive] = useState(user?.isActive ?? true);
  const { submit, pending, error, fields } = useSubmit(async () => {
    const input = { fullName, email, role };
    if (user) {
      const result = await api<{ user: User }>('PATCH', `/users/${user.id}`, { ...input, isActive });
      onSaved(result.user);
    } else {
      const result = await api<{ user: User; temporaryPassword: string }>('POST', '/users', input);
      onSaved(result.user, result.temporaryPassword);
    }
  });

  return (
    <form onSubmit={submit} noValidate>
      <ErrorNote error={error} />
      <Field
        label="Imię i nazwisko"
        autoComplete="off"
        value={fullName}
        onValue={setFullName}
        error={fields.fullName}
      />
      <Field
        label="Adres e-mail"
        type="email"
        autoComplete="off"
        hint="Służy do logowania."
        value={email}
        onValue={setEmail}
        error={fields.email}
      />
      <fieldset disabled={isSelf}>
        <legend>Rola</legend>
        <label className="choice">
          <input type="radio" name="role" checked={role === 'advisor'} onChange={() => setRole('advisor')} />
          <span>Doradca: prowadzi własne i przydzielone szkody</span>
        </label>
        <label className="choice">
          <input type="radio" name="role" checked={role === 'manager'} onChange={() => setRole('manager')} />
          <span>Kierownik: widzi wszystkie szkody i zarządza kontami</span>
        </label>
      </fieldset>
      {user && (
        <fieldset disabled={isSelf}>
          <legend>Dostęp</legend>
          <label className="choice">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(event) => setIsActive(event.target.checked)}
            />
            <span>Konto aktywne, może się logować</span>
          </label>
        </fieldset>
      )}
      {isSelf && <p className="muted">Własną rolę i dostęp może zmienić tylko inny kierownik.</p>}
      <div className="actions">
        <SubmitButton pending={pending}>{user ? 'Zapisz zmiany' : 'Dodaj pracownika'}</SubmitButton>
        <button type="button" onClick={onClose}>Anuluj</button>
      </div>
    </form>
  );
}

function ResetForm({
  user,
  onReset,
  onClose,
}: {
  user: User;
  onReset: (password: string) => void;
  onClose: () => void;
}) {
  const { submit, pending, error } = useSubmit(async () => {
    const result = await api<{ temporaryPassword: string }>('POST', `/users/${user.id}/reset-password`);
    onReset(result.temporaryPassword);
  });
  return (
    <form onSubmit={submit}>
      <ErrorNote error={error} />
      <p>
        Obecne hasło użytkownika {user.fullName} przestanie działać i nastąpi wylogowanie ze wszystkich
        urządzeń. Otrzymasz nowe hasło jednorazowe do przekazania.
      </p>
      <div className="actions">
        <SubmitButton pending={pending}>Zresetuj hasło</SubmitButton>
        <button type="button" onClick={onClose}>Anuluj</button>
      </div>
    </form>
  );
}

export function UsersPage({ me, onSelfChanged }: { me: User; onSelfChanged: (user: User) => void }) {
  const [users, setUsers] = useState<User[] | null>(null);
  const [loadError, setLoadError] = useState<RequestError | null>(null);
  const [view, setView] = useState<View | null>(null);

  const load = useCallback(async () => {
    try {
      setUsers((await api<{ users: User[] }>('GET', '/users')).users);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof RequestError ? error : new RequestError('internal'));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const close = () => setView(null);
  function saved(user: User, password?: string) {
    setView(password ? { kind: 'password', user, password } : null);
    if (user.id === me.id) onSelfChanged(user);
    void load();
  }

  return (
    <main>
      <div className="page-header">
        <h1>Pracownicy</h1>
        <button type="button" className="primary" onClick={() => setView({ kind: 'add' })}>
          Dodaj pracownika
        </button>
      </div>
      <ErrorNote error={loadError} />
      {loadError && <button type="button" onClick={() => void load()}>Spróbuj ponownie</button>}
      {!users && !loadError && <output className="muted">Wczytywanie…</output>}
      {users && (
        <table>
          <thead>
            <tr>
              <th scope="col">Imię i nazwisko</th>
              <th scope="col">Adres e-mail</th>
              <th scope="col">Rola</th>
              <th scope="col">Konto</th>
              <th scope="col"><span className="visually-hidden">Czynności</span></th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id} className={user.isActive ? undefined : 'inactive'}>
                <th scope="row">{user.fullName}{user.id === me.id && ' (Ty)'}</th>
                <td data-label="E-mail">{user.email}</td>
                <td data-label="Rola">{roleNames[user.role]}</td>
                <td data-label="Konto">
                  {!user.isActive && 'Wyłączone'}
                  {user.isActive && (user.mustChangePassword ? 'Czeka na ustawienie hasła' : 'Aktywne')}
                </td>
                <td className="row-actions">
                  <button
                    type="button"
                    className="link"
                    aria-label={`Edytuj: ${user.fullName}`}
                    onClick={() => setView({ kind: 'edit', user })}
                  >
                    Edytuj
                  </button>
                  {user.id !== me.id && (
                    <button
                      type="button"
                      className="link"
                      aria-label={`Zresetuj hasło: ${user.fullName}`}
                      onClick={() => setView({ kind: 'reset', user })}
                    >
                      Zresetuj hasło
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {view?.kind === 'add' && (
        <Dialog title="Nowy pracownik" onClose={close}>
          <UserForm isSelf={false} onSaved={saved} onClose={close} />
        </Dialog>
      )}
      {view?.kind === 'edit' && (
        <Dialog title="Edycja konta" onClose={close}>
          <UserForm user={view.user} isSelf={view.user.id === me.id} onSaved={saved} onClose={close} />
        </Dialog>
      )}
      {view?.kind === 'reset' && (
        <Dialog title="Zresetować hasło?" onClose={close}>
          <ResetForm user={view.user} onReset={(password) => saved(view.user, password)} onClose={close} />
        </Dialog>
      )}
      {view?.kind === 'password' && (
        <Dialog title="Hasło jednorazowe" onClose={close}>
          <p>
            Przekaż to hasło: <strong>{view.user.fullName}</strong> ({view.user.email}). Po zalogowaniu
            trzeba będzie ustawić własne.
          </p>
          <p className="one-time-password">{view.password}</p>
          <p className="muted">Po zamknięciu tego okna nie zobaczysz go ponownie.</p>
          <div className="actions">
            <button type="button" className="primary" onClick={close}>Hasło zapisane, zamknij</button>
          </div>
        </Dialog>
      )}
    </main>
  );
}
