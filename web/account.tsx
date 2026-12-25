import { useState } from 'react';
import type { User } from '../server/users.ts';
import { api, RequestError } from './api.ts';
import { ErrorNote, Field, SubmitButton, useSubmit } from './form.tsx';
import { roleNames } from './messages.ts';

type Props = { user: User; onChanged: (user: User) => void };

function PasswordForm({ user, onChanged }: Props) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [saved, setSaved] = useState(false);
  const { submit, pending, error, fields } = useSubmit(async () => {
    setSaved(false);
    if (newPassword !== repeated) {
      throw new RequestError('validation_failed', { repeated: 'password_mismatch' });
    }
    const result = await api<{ user: User }>('POST', '/me/password', { currentPassword, newPassword });
    setCurrentPassword('');
    setNewPassword('');
    setRepeated('');
    setSaved(true);
    onChanged(result.user);
  });

  return (
    <form onSubmit={submit} noValidate>
      <ErrorNote error={error} />
      {saved && <output className="note note-success">Hasło zostało zmienione.</output>}
      <input type="hidden" name="username" autoComplete="username" value={user.email} />
      <Field
        label={user.mustChangePassword ? 'Hasło jednorazowe' : 'Obecne hasło'}
        type="password"
        autoComplete="current-password"
        value={currentPassword}
        onValue={setCurrentPassword}
        error={fields.currentPassword}
      />
      <Field
        label="Nowe hasło"
        type="password"
        autoComplete="new-password"
        hint="Co najmniej 12 znaków, na przykład kilka słów."
        value={newPassword}
        onValue={setNewPassword}
        error={fields.newPassword}
      />
      <Field
        label="Powtórz nowe hasło"
        type="password"
        autoComplete="new-password"
        value={repeated}
        onValue={setRepeated}
        error={fields.repeated}
      />
      <SubmitButton pending={pending}>Zapisz nowe hasło</SubmitButton>
    </form>
  );
}

/** Shown instead of the app until a one-time password has been replaced. */
export function FirstPasswordPage(props: Props & { onSignOut: () => void }) {
  return (
    <main className="narrow">
      <p className="brand">Szkody komunikacyjne</p>
      <h1>Ustaw własne hasło</h1>
      <p className="muted">
        {props.user.fullName}, używasz hasła jednorazowego. Ustaw własne, aby przejść do aplikacji.
      </p>
      <PasswordForm {...props} />
      <button type="button" className="link" onClick={props.onSignOut}>Wyloguj się</button>
    </main>
  );
}

export function AccountPage(props: Props) {
  const { user } = props;
  return (
    <main>
      <h1>Moje konto</h1>
      <dl className="details">
        <div><dt>Imię i nazwisko</dt><dd>{user.fullName}</dd></div>
        <div><dt>Adres e-mail</dt><dd>{user.email}</dd></div>
        <div><dt>Rola</dt><dd>{roleNames[user.role]}</dd></div>
      </dl>
      <section className="form-section">
        <h2>Zmiana hasła</h2>
        <PasswordForm {...props} />
      </section>
    </main>
  );
}
