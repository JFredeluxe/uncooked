// What a finished call leaves behind: a transcript read back out of the chat, and
// a short summary written only when asked for, so a call never costs anything on its own.
import { ProviderError } from './provider.ts';
import type { Completer } from './study-gen.ts';
import type { Store } from './store.ts';
import { fence, UNTRUSTED_RULE } from './untrusted.ts';
import type { CallRecord, Message } from './types.ts';

/** A call nobody hung up properly is read for at most this long. */
const UNENDED_MS = 60 * 60_000;
/** Lyra's last words can land just after the hang-up. */
const SLACK_MS = 5_000;
/** Enough for a long call; the summary only ever sees the start of a longer one. */
const SUMMARY_CHARS = 9000;

export interface Line {
  who: 'you' | 'lyra';
  text: string;
  at: number;
}

/** Only calls that were picked up have anything to read. */
export function transcriptOf(store: Store, call: CallRecord, now = Date.now()): Line[] {
  if (call.status !== 'answered' || call.startedAt === null) return [];
  const to = call.endedAt !== null ? call.endedAt + SLACK_MS : Math.min(call.startedAt + UNENDED_MS, now);
  return store
    .messagesBetween(call.startedAt, to)
    .filter((m: Message) => m.text.trim() && (m.role === 'user' || m.role === 'assistant') && m.status !== 'error')
    .map((m) => ({ who: m.role === 'user' ? 'you' : 'lyra', text: m.text.trim(), at: m.createdAt }) as Line);
}

/** How long it lasted, in whole seconds, or null if nobody hung up properly. */
export const durationOf = (call: CallRecord): number | null =>
  call.startedAt !== null && call.endedAt !== null ? Math.max(0, Math.round((call.endedAt - call.startedAt) / 1000)) : null;

const RULES =
  'You write notes on a phone call between a user and their assistant Lyra. ' +
  'Reply with two to five short lines of plain text, each starting with "- ". Say what was talked about, ' +
  'anything decided, and anything the user or Lyra said they would do. Do not invent anything that is not in the call. ' +
  'Write in lower case, casual and brief, the way the user would jot it down. ' + UNTRUSTED_RULE;

/** Turns a transcript into a few lines of notes. */
export async function summarizeCall(complete: Completer, lines: Line[]): Promise<string> {
  if (lines.length === 0) throw new ProviderError('Nothing was said on that call, so there is nothing to summarise.');
  const text = lines.map((l) => `${l.who === 'you' ? 'user' : 'lyra'}: ${l.text}`).join('\n');
  const reply = (
    await complete([
      { role: 'system', content: RULES },
      { role: 'user', content: `Summarise this call.\n\n${fence('call transcript', text, SUMMARY_CHARS)}` },
    ])
  ).trim();
  const kept = reply
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 6)
    .map((line) => (line.startsWith('- ') ? line : `- ${line.replace(/^[-*•]\s*/, '')}`))
    .join('\n')
    .slice(0, 900);
  if (!kept) throw new ProviderError("The model didn't write a summary. Try again.");
  return kept;
}
