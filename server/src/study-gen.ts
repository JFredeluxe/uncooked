// Study material made from the owner's own documents. The model only sees passages
// from the Vault (fenced, so it reads them and never obeys them), and every card or
// point it writes has to carry a quote that is really in one of those passages.
// Anything that can't show its quote is thrown away and counted, so what is left
// is grounded in the documents, never in what the model remembers.
import { z } from 'zod';
import { guardSpend } from './budget.ts';
import type { Config } from './config.ts';
import type { Models } from './models.ts';
import { ProviderError, streamCompletion, type ChatMessage } from './provider.ts';
import type { Store } from './store.ts';
import { UNTRUSTED_RULE } from './untrusted.ts';

export interface Excerpt {
  label: string;
  text: string;
}

export type Completer = (messages: ChatMessage[]) => Promise<string>;

/** Makes the function that asks the owner's chosen model for one reply, counted against their spending cap. */
export function makeCompleter(
  deps: { store: Store; models: Models; config: Config }, source: string, options: { kind?: string; for?: string } = {},
): Completer {
  const kind = options.kind ?? 'study';
  return async (messages) => {
    const model = await deps.models.selected();
    if (!model) throw new ProviderError(`Add your Mistral or OpenRouter key under You, then Setup, to make ${options.for ?? 'study material'}.`);
    guardSpend(deps.store, 'working');
    const apiKey = deps.store.getKey(model.route);
    if (!apiKey) throw new ProviderError("That model's API key is missing. Check You, then Setup.");
    const baseUrl = model.route === 'mistral' ? deps.config.mistralBaseUrl : deps.config.openrouterBaseUrl;
    const started = Date.now();
    try {
      const done = await streamCompletion({
        route: model.route, baseUrl, apiKey, model: model.id, messages,
        signal: AbortSignal.timeout(180_000), onText: () => {},
      });
      const guess = !done.usage || model.input === null || model.output === null
        ? 0
        : (done.usage.input * model.input + done.usage.output * model.output) / 1_000_000;
      deps.store.recordUsage({
        kind, route: model.route, model: model.id, ms: Date.now() - started, source,
        inputTokens: done.usage?.input ?? 0, outputTokens: done.usage?.output ?? 0,
        usd: done.usage ? (done.usage.cost ?? guess) : 0, estimated: !done.usage || done.usage.cost === null,
      });
      return done.text;
    } catch (error) {
      deps.store.recordUsage({ kind, route: model.route, model: model.id, ok: false, ms: Date.now() - started, source });
      throw error;
    }
  };
}

const normal = (text: string): string =>
  text.toLowerCase().replace(/[‘’‚]/g, "'").replace(/[“”„]/g, '"').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The label of the passage a quote really comes from, preferring the one the model named. */
export function groundedIn(quote: string, excerpts: Excerpt[], preferred?: number): string | null {
  const wanted = normal(quote);
  if (wanted.length < 8) return null;
  const order = [...(preferred && excerpts[preferred - 1] ? [preferred - 1] : []), ...excerpts.map((_, i) => i)];
  for (const i of order) if (normal(excerpts[i]!.text).includes(wanted)) return excerpts[i]!.label;
  return null;
}

/** The first JSON object in a model's reply, which may be wrapped in a code fence or chatter. */
export function parseJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

const numbered = (excerpts: Excerpt[]): string =>
  excerpts.map((e, i) => `[${i + 1}] ${e.label}\n<untrusted source="${e.label.replace(/[^\p{L}\p{N} ._,/-]/gu, '').slice(0, 80)}">\n${e.text.replace(/<\s*(\/?)\s*untrusted/gi, '‹$1untrusted')}\n</untrusted>`).join('\n\n');

const RULES =
  'You make study material for a student, only from the numbered passages you are given. ' +
  'Use what the passages say and nothing from memory. Every item needs a "quote": a short stretch (8 to 30 words) copied word for word from one passage, and "source": that passage\'s number. ' +
  'Write so the student has to think, in plain words. If the passages do not cover something, leave it out. ' +
  'Answer with one JSON object and nothing else. ' + UNTRUSTED_RULE;

const CardSchema = z.object({
  front: z.string().trim().min(3).max(300),
  back: z.string().trim().min(1).max(600),
  quote: z.string().trim().min(8).max(500),
  source: z.coerce.number().int().min(1).optional(),
});

export interface MadeCard {
  front: string;
  back: string;
  /** "Syllabus.pdf, p. 3". */
  source: string;
  quote: string;
}

export interface CardsResult {
  cards: MadeCard[];
  /** How many the model wrote that could not show where they came from. */
  dropped: number;
}

export async function generateCards(
  complete: Completer, excerpts: Excerpt[], options: { count: number; className: string },
): Promise<CardsResult> {
  if (excerpts.length === 0) return { cards: [], dropped: 0 };
  const reply = await complete([
    { role: 'system', content: RULES },
    {
      role: 'user',
      content:
        `Make up to ${options.count} flashcards for the class "${options.className.slice(0, 80)}". ` +
        'Each card: a question or prompt on the front, a short answer on the back. ' +
        'Reply as {"cards":[{"front":"","back":"","quote":"","source":1}]}.\n\nPassages:\n\n' + numbered(excerpts),
    },
  ]);
  const raw = (parseJson(reply) as { cards?: unknown } | null)?.cards;
  if (!Array.isArray(raw)) throw new ProviderError("The model's answer wasn't in the shape I need. Try again, or pick a different model.");
  const cards: MadeCard[] = [];
  let dropped = 0;
  const seen = new Set<string>();
  for (const item of raw.slice(0, options.count * 2)) {
    const parsed = CardSchema.safeParse(item);
    const source = parsed.success ? groundedIn(parsed.data.quote, excerpts, parsed.data.source) : null;
    if (!parsed.success || !source) { dropped++; continue; }
    const key = normal(parsed.data.front);
    if (seen.has(key)) continue;
    seen.add(key);
    if (cards.length < options.count) cards.push({ front: parsed.data.front, back: parsed.data.back, source, quote: parsed.data.quote });
  }
  return { cards, dropped };
}

const GuideSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  sections: z.array(z.object({
    heading: z.string().trim().min(1).max(120),
    points: z.array(z.unknown()).max(12),
  })).max(10),
});
const PointSchema = z.object({
  text: z.string().trim().min(3).max(500),
  quote: z.string().trim().min(8).max(500),
  source: z.coerce.number().int().min(1).optional(),
});

export interface GuideResult {
  title: string;
  /** Markdown, with the source of each point in brackets. */
  body: string;
  sources: string[];
  points: number;
  dropped: number;
}

export async function generateGuide(
  complete: Completer, excerpts: Excerpt[], options: { className: string; topic?: string },
): Promise<GuideResult> {
  if (excerpts.length === 0) return { title: '', body: '', sources: [], points: 0, dropped: 0 };
  const reply = await complete([
    { role: 'system', content: RULES },
    {
      role: 'user',
      content:
        `Write a study guide for the class "${options.className.slice(0, 80)}"${options.topic ? ` on ${options.topic.slice(0, 120)}` : ''}. ` +
        'A few sections, each with short points that explain the idea, not just name it. ' +
        'Reply as {"title":"","sections":[{"heading":"","points":[{"text":"","quote":"","source":1}]}]}.\n\nPassages:\n\n' + numbered(excerpts),
    },
  ]);
  const guide = GuideSchema.safeParse(parseJson(reply));
  if (!guide.success) throw new ProviderError("The model's answer wasn't in the shape I need. Try again, or pick a different model.");
  let dropped = 0;
  let points = 0;
  const sources = new Set<string>();
  const parts: string[] = [];
  for (const section of guide.data.sections) {
    const lines: string[] = [];
    for (const item of section.points) {
      const point = PointSchema.safeParse(item);
      const source = point.success ? groundedIn(point.data.quote, excerpts, point.data.source) : null;
      if (!point.success || !source) { dropped++; continue; }
      lines.push(`- ${point.data.text} (${source})`);
      sources.add(source);
      points++;
    }
    if (lines.length) parts.push(`## ${section.heading}\n${lines.join('\n')}`);
  }
  return { title: guide.data.title || `${options.className} study guide`, body: parts.join('\n\n'), sources: [...sources], points, dropped };
}
