import { type FormEvent, type InputHTMLAttributes, type ReactNode, useId, useState } from 'react';
import { RequestError } from './api.ts';
import { message } from './messages.ts';

/** Tracks the pending state and errors of one form or action. */
export function useSubmit(action: () => Promise<void>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<RequestError | null>(null);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      if (!(caught instanceof RequestError)) console.error(caught);
      setError(caught instanceof RequestError ? caught : new RequestError('internal'));
    } finally {
      setPending(false);
    }
  }
  return { submit, pending, error, fields: error?.fields ?? {} };
}

export function ErrorNote({ error }: { error: RequestError | null }) {
  return error && <p className="note note-error" role="alert">{message(error.code)}</p>;
}

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & {
  label: string;
  hint?: string;
  error?: string | undefined;
  onValue: (value: string) => void;
};

export function Field({ label, hint, error, onValue, ...input }: FieldProps) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        {...input}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? `${id}-help` : undefined}
        onChange={(event) => onValue(event.target.value)}
      />
      {(error || hint) && (
        <p id={`${id}-help`} className={error ? 'field-error' : 'field-hint'}>
          {error ? message(error) : hint}
        </p>
      )}
    </div>
  );
}

export function SubmitButton({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <button type="submit" className="primary" disabled={pending}>
      {pending ? 'Zapisywanie…' : children}
    </button>
  );
}
