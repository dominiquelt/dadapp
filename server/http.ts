import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { Db } from './db.ts';
import type { User } from './users.ts';

export type AppEnv = { Variables: { db: Db; user: User } };

/**
 * An expected failure. Clients receive `code` and `fields` (field name -> code), never prose:
 * the Polish wording lives in web/messages.ts.
 */
export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;
  readonly fields: Record<string, string>;

  constructor(status: ContentfulStatusCode, code: string, fields: Record<string, string> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

/** A required, trimmed text field whose validation messages are error codes. */
export const text = (max: number) =>
  z.string({ error: 'required' }).trim().min(1, 'required').max(max, 'too_long');

/** Optional free text. Omitted keeps the stored value; an empty string clears it. */
export const notes = z.string().trim().max(2000, 'too_long').optional();

const dateMessage = (issue: { input?: unknown }) =>
  issue.input === undefined || issue.input === '' ? 'required' : 'invalid_date';

/** A real calendar day as YYYY-MM-DD. */
export const calendarDate = z.iso.date({ error: dateMessage });

/** A Warsaw day and clock time as YYYY-MM-DDTHH:mm, the value of a datetime-local input. */
export const localDateTime = z.iso.datetime({ local: true, precision: -1, error: dateMessage });

export async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new ApiError(400, 'invalid_json');
    throw error;
  }
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const field = issue.path.join('.');
    if (field) fields[field] ??= /^[a-z_]+$/.test(issue.message) ? issue.message : 'invalid';
  }
  throw new ApiError(400, 'validation_failed', fields);
}

/** The version of the claim that a form was opened with, or null if the client did not send one. */
export function readVersion(c: Context): number | null {
  const raw = c.req.header('X-Claim-Version');
  if (raw === undefined) return null;
  if (!/^\d{1,15}$/.test(raw)) throw new ApiError(400, 'validation_failed', { version: 'invalid' });
  return Number(raw);
}

export function readId(c: Context, name = 'id'): number {
  const raw = c.req.param(name) ?? '';
  if (!/^[1-9]\d{0,14}$/.test(raw)) throw new ApiError(404, 'not_found');
  return Number(raw);
}
