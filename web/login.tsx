import { useState } from 'react';
import type { User } from '../server/users.ts';
import { api } from './api.ts';
import { ErrorNote, Field, useSubmit } from './form.tsx';

export function LoginPage({ onSignedIn, notice }: { onSignedIn: (user: User) => void; notice: string }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { submit, pending, error, fields } = useSubmit(async () => {
    const { user } = await api<{ user: User }>('POST', '/login', { email, password });
    onSignedIn(user);
  });

  return (
    <main className="narrow">
      <p className="brand">Szkody komunikacyjne</p>
      <h1>Zaloguj się</h1>
      {notice && !error && <output className="note">{notice}</output>}
      <form onSubmit={submit} noValidate>
        <ErrorNote error={error} />
        <Field
          label="Adres e-mail"
          type="email"
          autoComplete="username"
          value={email}
          onValue={setEmail}
          error={fields.email}
        />
        <Field
          label="Hasło"
          type="password"
          autoComplete="current-password"
          value={password}
          onValue={setPassword}
          error={fields.password}
        />
        <button type="submit" className="primary wide" disabled={pending}>
          {pending ? 'Logowanie…' : 'Zaloguj się'}
        </button>
      </form>
      <p className="muted">Nie pamiętasz hasła? Poproś kierownika o jego zresetowanie.</p>
    </main>
  );
}
