import {
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { api, RequestError } from './api.ts';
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

export function TextArea({
  label,
  value,
  onValue,
  error,
}: {
  label: string;
  value: string;
  onValue: (value: string) => void;
  error?: string | undefined;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        rows={4}
        maxLength={2000}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-help` : undefined}
        onChange={(event) => onValue(event.target.value)}
      />
      {error && <p id={`${id}-help`} className="field-error">{message(error)}</p>}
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

export function Buttons({ pending, label, onClose }: { pending: boolean; label: string; onClose: () => void }) {
  return (
    <div className="actions">
      <SubmitButton pending={pending}>{label}</SubmitButton>
      <button type="button" onClick={onClose}>Anuluj</button>
    </div>
  );
}

export function Select({
  label,
  error,
  value,
  onValue,
  children,
}: {
  label: string;
  error?: string | undefined;
  value: string;
  onValue: (value: string) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-help` : undefined}
        onChange={(event) => onValue(event.target.value)}
      >
        {children}
      </select>
      {error && <p id={`${id}-help`} className="field-error">{message(error)}</p>}
    </div>
  );
}

/** Loads `path`, and again whenever it changes or `reload` is called. */
export function useLoad<T>(path: string) {
  const [state, setState] = useState<{ path: string; data?: T; error?: RequestError }>({ path });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const request = ++latest.current;
    try {
      const data = await api<T>('GET', path);
      if (request === latest.current) setState({ path, data });
    } catch (caught) {
      const error = caught instanceof RequestError ? caught : new RequestError('internal');
      if (request === latest.current) setState({ path, error });
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  // Never show what was loaded for another path.
  const current = state.path === path ? state : undefined;
  return { data: current?.data, error: current?.error ?? null, reload };
}

/** Reloads every minute, so that an overview left open shows other people's changes. */
export function useRefresh(reload: () => Promise<void>) {
  useEffect(() => {
    const timer = setInterval(() => void reload(), 60_000);
    return () => clearInterval(timer);
  }, [reload]);
}

export function LoadState(props: { data: unknown; error: RequestError | null; onRetry: () => void }) {
  if (props.error) {
    return (
      <>
        <ErrorNote error={props.error} />
        <button type="button" onClick={() => void props.onRetry()}>Spróbuj ponownie</button>
      </>
    );
  }
  return !props.data && <output className="muted">Wczytywanie…</output>;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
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
