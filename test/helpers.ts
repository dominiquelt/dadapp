import { createApp } from '../server/app.ts';
import { openDatabase } from '../server/db.ts';
import { createUser, type Role } from '../server/users.ts';

export const password = 'correct horse battery';

export function setup() {
  const db = openDatabase(':memory:');
  const app = createApp(db);

  /** A browser-like client that keeps its session cookie. */
  function client() {
    let cookie = '';
    return {
      get cookie() {
        return cookie;
      },
      set cookie(value: string) {
        cookie = value;
      },
      async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
        const response = await app.request(`http://localhost${path}`, {
          method,
          headers: { Host: 'localhost', 'Content-Type': 'application/json', Cookie: cookie, ...headers },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const setCookie = response.headers.get('Set-Cookie');
        if (setCookie) cookie = setCookie.split(';')[0]!;
        const type = response.headers.get('Content-Type') ?? '';
        // oxlint-disable-next-line typescript/no-explicit-any -- tests assert on arbitrary JSON
        const data: any = type.includes('json') ? await response.json() : await response.text();
        return { status: response.status, headers: response.headers, data };
      },
    };
  }

  /** Creates a user, signs in and replaces the one-time password through the real API. */
  async function signedIn(role: Role, name: string) {
    const email = `${name.toLowerCase()}@example.com`;
    const created = await createUser(db, null, { email, fullName: name, role });
    const session = client();
    await session.call('POST', '/api/login', { email, password: created.temporaryPassword });
    const changed = await session.call('POST', '/api/me/password', {
      currentPassword: created.temporaryPassword,
      newPassword: password,
    });
    if (changed.status !== 200) throw new Error(`Setup failed: ${JSON.stringify(changed.data)}`);
    return { ...created.user, email, session, call: session.call };
  }

  return { db, app, client, signedIn };
}
