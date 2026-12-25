const maxAttempts = 10;
const windowMs = 15 * 60_000;

/** Limits password guesses per account. Kept in memory: a restart clears it. */
export function createLoginThrottle(now: () => number = Date.now) {
  const attempts = new Map<string, { count: number; resetAt: number }>();

  return {
    /** Counts the attempt before the password is checked, so parallel guesses are limited too. */
    attempt(key: string): boolean {
      const time = now();
      for (const [other, { resetAt }] of attempts) if (resetAt <= time) attempts.delete(other);
      const entry = attempts.get(key) ?? { count: 0, resetAt: time + windowMs };
      if (entry.count >= maxAttempts) return false;
      entry.count += 1;
      attempts.set(key, entry);
      return true;
    },
    clear(key: string) {
      attempts.delete(key);
    },
  };
}
