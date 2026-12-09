import { z } from 'zod';

/** A date and time with a UTC offset, or just a date. */
export const due = z
  .string()
  .describe('ISO 8601 date and time with UTC offset, e.g. 2026-12-10T23:59:00-05:00')
  .refine((v) => /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v)), 'not a valid date');

export const repeat = z.enum(['daily', 'weekdays', 'weekly', 'monthly']);

/** Card numbers, social security numbers, passwords and keys stay out of the notes. */
export const SECRET =
  /\b(?:\d[ -]?){12,18}\d\b|\b\d{3}-\d{2}-\d{4}\b|\b(?:password|passcode|passwd|pin)\b\s*(?:is\b|=|:)|\bsk-[\w-]{16,}/i;
