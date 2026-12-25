export class RequestError extends Error {
  readonly code: string;
  readonly fields: Record<string, string>;

  constructor(code: string, fields: Record<string, string> = {}) {
    super(code);
    this.code = code;
    this.fields = fields;
  }
}

let onSignedOut = () => {};

/** Registers what to do when the server reports that the session has ended. */
export function setSignedOutHandler(handler: () => void) {
  onSignedOut = handler;
}

/**
 * Calls the API and returns its JSON, or throws a RequestError whose code maps to a message. Forms
 * that overwrite part of a claim pass its `version`, so that the server can refuse outdated ones.
 */
export async function api<T>(method: string, path: string, body?: unknown, version?: number): Promise<T> {
  let response: Response;
  let data;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: {
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(version !== undefined && { 'X-Claim-Version': String(version) }),
      },
      body: body === undefined ? null : JSON.stringify(body),
    });
    data = await response.json();
  } catch (error) {
    console.error(error);
    throw new RequestError('network');
  }
  if (response.ok) return data as T;
  const { code = 'internal', fields = {} } = data?.error ?? {};
  if (code === 'unauthenticated') onSignedOut();
  throw new RequestError(code, fields);
}
