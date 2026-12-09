import type { BudgetState } from './budget.ts';
import type { Model } from './types.ts';

/**
 * The optional "auto" model picker.
 *
 * What it will do: on an easy turn, use the cheapest model from a pool the owner
 * opted into, if that model can actually do the job. What it will not do:
 *  - pick anything the owner did not put in the pool,
 *  - pick a model whose price the provider never told us (so it can't be ranked
 *    as cheap, and can't be checked against the monthly cap),
 *  - pick a hand-typed (custom) model, whose abilities are unknown,
 *  - claim a model is smarter or better than another. It only knows price,
 *    photo support, tool support and context size, and only when a provider said so.
 * It can only ever lower the cost of a turn, never raise it above the chosen model.
 */

export type RouterMode = 'manual' | 'auto';

export interface RouterSettings {
  mode: RouterMode;
  /** Model keys ("<route>:<id>") the owner allows auto mode to use. */
  pool: string[];
}

export const DEFAULT_ROUTER: RouterSettings = { mode: 'manual', pool: [] };
export const MAX_POOL = 12;

export interface Need {
  vision: boolean;
  /** Lyra acts through tools (tasks, memory, calls), so a model without them can't do the job. */
  tools: boolean;
  /** Rough size of the request. */
  tokens: number;
  /** A long or heavy ask, where the owner's own pick is the better default. */
  hard: boolean;
}

export interface Picked {
  model: Model;
  /** Shown under the reply. null when nothing changed from the owner's own pick. */
  note: string | null;
}

/** Models can differ a lot; this is what any chat model here is known to take, used only when the window is unreported. */
const SAFE_UNREPORTED_TOKENS = 8_000;
/** Leave room for the reply. */
const WINDOW_USE = 0.8;
export const FAILURE_LIMIT = 2;
export const FAILURE_WINDOW_MS = 10 * 60_000;

const HARD_WORDS =
  /\b(explain|why|how does|plan|write|essay|analy[sz]e|compare|debug|code|step[- ]by[- ]step|summari[sz]e|translate|study|quiz|homework|prove|solve|draft|review|schedule my|figure out)\b/i;

export function looksHard(text: string): boolean {
  if (text.length > 500) return true;
  if (text.includes('```')) return true;
  if ((text.match(/\?/g)?.length ?? 0) > 2) return true;
  return HARD_WORDS.test(text);
}

/** About four characters to a token. Only used to keep a huge request away from a small window. */
export function estimateTokens(chars: number, photos: number): number {
  return Math.ceil((chars + 6_000) / 4) + photos * 1_500;
}

const price = (m: Model): number | null => (m.input === null || m.output === null ? null : m.input + m.output);

const fits = (m: Model, tokens: number): boolean =>
  m.context != null ? tokens <= m.context * WINDOW_USE : tokens <= SAFE_UNREPORTED_TOKENS;

const meets = (m: Model, need: Need): boolean => (!need.tools || m.tools) && (!need.vision || m.vision) && fits(m, need.tokens);

export interface RouteInput {
  models: Model[];
  /** The owner's own pick (or the app's default when they never chose). */
  selected: Model | null;
  settings: RouterSettings;
  need: Need;
  level: BudgetState['level'];
  /** True when a model has been failing lately. */
  failing: (model: Model) => boolean;
}

/** Why a model was passed over, in words for the owner. null when nothing was missing. */
function whyNot(m: Model, need: Need, failing: boolean): string | null {
  if (failing) return 'was having trouble';
  if (need.vision && !m.vision) return "can't see photos";
  if (need.tools && !m.tools) return "can't use my tools";
  if (!fits(m, need.tokens)) return "can't take this much text";
  return null;
}

export function chooseModel(input: RouteInput): Picked | null {
  const { models, selected, settings, need, level, failing } = input;
  const own = (note: string | null = null): Picked | null => (selected ? { model: selected, note } : null);
  if (settings.mode !== 'auto' || settings.pool.length === 0) return own();

  const candidates = settings.pool
    .map((key) => models.find((m) => m.key === key))
    .filter((m): m is Model => m !== undefined)
    .filter((m) => !m.custom && price(m) !== null && meets(m, need) && !failing(m))
    .sort((a, b) => price(a)! - price(b)! || a.name.localeCompare(b.name));
  const cheapest = candidates[0];

  const selectedBlocker = selected ? whyNot(selected, need, failing(selected)) : 'is not set up';
  const selectedOk = selected !== null && selectedBlocker === null;

  // The owner's pick can't do this turn: stand in with the closest-priced pool model.
  if (!selectedOk) {
    if (candidates.length === 0) return own(); // nothing safe to swap in, so let the normal error show
    const target = selected ? price(selected) : null;
    const stand = target === null
      ? cheapest!
      : candidates.reduce((best, m) => (Math.abs(price(m)! - target) < Math.abs(price(best)! - target) ? m : best));
    return { model: stand, note: `Auto: ${selected?.name ?? 'your pick'} ${selectedBlocker}, so I used ${stand.name}.` };
  }

  if (!cheapest) return own();
  const selectedPrice = price(selected);
  const saves = selectedPrice === null || price(cheapest)! < selectedPrice;
  if (!saves || cheapest.key === selected.key) return own();

  // Budget getting tight: always take the saving.
  if (level !== 'ok') return { model: cheapest, note: `Auto: budget is getting tight, so I used ${cheapest.name}.` };
  // Hard turns keep the owner's pick. Easy ones take the saving.
  if (need.hard) return own();
  return { model: cheapest, note: `Auto: easy one, so I used ${cheapest.name}.` };
}
