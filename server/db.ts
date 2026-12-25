import { chmodSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';

export type Db = Database.Database;

const migrationsDir = join(import.meta.dirname, 'migrations');

export function openDatabase(path = process.env.DATABASE_PATH ?? 'data/app.db'): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path);
  // Only the account running the server may read customers' data. SQLite gives its -wal and -shm
  // files the same permissions.
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.pragma('journal_mode = WAL');
  // Without this, a power cut could undo changes the user was already told were saved.
  db.pragma('synchronous = FULL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

/** Applies each NNN_name.sql file once, in order. `user_version` holds the last applied number. */
function migrate(db: Db) {
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .toSorted();
  db.transaction(() => {
    const current = db.pragma('user_version', { simple: true }) as number;
    for (const file of files) {
      const version = Number.parseInt(file, 10);
      if (version <= current) continue;
      db.exec(readFileSync(join(migrationsDir, file), 'utf8'));
      db.pragma(`user_version = ${version}`);
    }
  }).immediate();
}
