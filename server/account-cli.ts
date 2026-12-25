import { openDatabase } from './db.ts';
import { ApiError } from './http.ts';
import { createUser, emailSchema, fullNameSchema, resetPassword } from './users.ts';

const usage = `Usage:
  npm run account -- create-manager <email> "<full name>"
  npm run account -- reset-password <email>`;

const [command, rawEmail, rawName] = process.argv.slice(2);
const email = emailSchema.safeParse(rawEmail);
const fullName = fullNameSchema.safeParse(rawName);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!email.success) fail(usage);
const db = openDatabase();
try {
  if (command === 'create-manager' && fullName.success) {
    const created = await createUser(db, null, {
      email: email.data,
      fullName: fullName.data,
      role: 'manager',
    });
    console.log(`Manager ${email.data} created. One-time password: ${created.temporaryPassword}`);
  } else if (command === 'reset-password') {
    const row = db.prepare('SELECT id FROM users WHERE email = ?').get(email.data) as
      | { id: number }
      | undefined;
    if (!row) fail(`No account uses ${email.data}.`);
    const reset = await resetPassword(db, null, row.id);
    console.log(`Password for ${email.data} reset. One-time password: ${reset.temporaryPassword}`);
  } else {
    fail(usage);
  }
} catch (error) {
  if (error instanceof ApiError && error.fields.email) fail(`An account for ${email.data} already exists.`);
  throw error;
} finally {
  db.close();
}
