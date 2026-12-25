import { randomBytes, randomInt, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { z } from 'zod';

// One of the scrypt settings recommended by the OWASP Password Storage Cheat Sheet (32 MiB per hash).
const cost = { N: 2 ** 15, r: 8, p: 3 };
const keyLength = 32;

// Hashing uses the same few threads that read files, so without a limit a flood of sign-ins would
// also stop the app's pages from loading.
const maxRunning = 2;
const maxWaiting = 20;
let running = 0;
const waiting: (() => void)[] = [];

/** Whether anonymous requests that need hashing should be turned away for now. */
export const passwordsBusy = () => waiting.length >= maxWaiting;

async function takeTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running < maxRunning) running += 1;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    // The turn passes straight to the next in line, so `running` only drops when nobody waits.
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

export const newPasswordSchema = z
  .string({ error: 'required' })
  .min(12, 'password_too_short')
  .max(200, 'too_long');

function derive(password: string, salt: Buffer, length: number, options: ScryptOptions) {
  return takeTurn(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        // Normalised so that Polish letters match regardless of how the keyboard composes them.
        scrypt(
          password.normalize('NFC'),
          salt,
          length,
          { ...options, maxmem: 128 * 1024 * 1024 },
          (error, key) => (error ? reject(error) : resolve(key)),
        );
      }),
  );
}

/** Format: scrypt$N$r$p$salt$key. The cost is stored so it can be raised later. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, keyLength, cost);
  return ['scrypt', cost.N, cost.r, cost.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, N, r, p, salt, key] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !key) throw new Error('Unknown password hash format');
  const expected = Buffer.from(key, 'base64');
  const actual = await derive(password, Buffer.from(salt, 'base64'), expected.length, {
    N: Number(N),
    r: Number(r),
    p: Number(p),
  });
  return timingSafeEqual(actual, expected);
}

/** A random one-time password without characters that are easily confused when read aloud. */
export function temporaryPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const group = () => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return [group(), group(), group(), group()].join('-');
}
