import type { Role } from '../server/users.ts';

export const roleNames: Record<Role, string> = { manager: 'Kierownik', advisor: 'Doradca' };

const messages: Record<string, string> = {
  // General
  network: 'Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie.',
  internal: 'Wystąpił błąd serwera. Spróbuj ponownie za chwilę.',
  validation_failed: 'Popraw zaznaczone pola.',
  not_found: 'Nie znaleziono tego rekordu.',
  forbidden: 'Nie masz uprawnień do tej czynności.',
  unauthenticated: 'Sesja wygasła. Zaloguj się ponownie.',
  // Fields
  required: 'To pole jest wymagane.',
  too_long: 'Wpisana wartość jest za długa.',
  invalid: 'Nieprawidłowa wartość.',
  invalid_email: 'Podaj prawidłowy adres e-mail.',
  email_taken: 'Ten adres e-mail jest już używany.',
  password_too_short: 'Hasło musi mieć co najmniej 12 znaków.',
  password_unchanged: 'Nowe hasło musi być inne niż obecne.',
  password_mismatch: 'Hasła nie są takie same.',
  wrong_password: 'Obecne hasło jest nieprawidłowe.',
  invalid_assignee: 'Wybierz doradcę z aktywnym kontem.',
  // Sign-in and accounts
  invalid_credentials: 'Nieprawidłowy adres e-mail lub hasło.',
  too_many_attempts: 'Zbyt wiele prób. Spróbuj ponownie za 15 minut.',
  password_change_required: 'Najpierw ustaw własne hasło.',
  cannot_change_own_access: 'Nie możesz zmienić własnej roli ani wyłączyć własnego konta.',
  cannot_reset_own_password: 'Własne hasło zmienisz na stronie „Moje konto”.',
  last_manager: 'W systemie musi pozostać co najmniej jeden aktywny kierownik.',
};

export const message = (code: string) => messages[code] ?? 'Coś poszło nie tak. Spróbuj ponownie.';
