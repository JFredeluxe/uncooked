import { ProviderError } from './provider.ts';
import type { Store } from './store.ts';

/** The point at which the app starts saying it is getting close. */
export const WARN_FRACTION = 0.8;
export const DEFAULT_DAILY_REQUESTS = 600;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface BudgetState {
  spent: number;
  cap: number | null;
  remaining: number | null;
  level: 'ok' | 'warn' | 'over';
}

export function budget(store: Store): BudgetState {
  const spent = store.spent();
  const cap = store.getSetting<number | null>('spendCap', null);
  if (cap === null) return { spent, cap, remaining: null, level: 'ok' };
  return {
    spent, cap, remaining: Math.max(0, cap - spent),
    level: spent >= cap ? 'over' : spent >= cap * WARN_FRACTION ? 'warn' : 'ok',
  };
}

/**
 * Stops a request that would break the monthly cap or the daily request ceiling.
 * The ceiling is a second safety net: a loop that makes many cheap requests never
 * reaches the cap, but still should not run unchecked.
 */
export function guardSpend(store: Store, doing: 'chatting' | 'calling' | 'working', now = Date.now()): void {
  const state = budget(store);
  if (state.cap !== null && state.level === 'over') {
    throw new ProviderError(`You hit your $${state.cap.toFixed(2)} monthly cap. Raise it under You, then Setup, to keep ${doing}.`);
  }
  const limit = store.getSetting<number>('dailyRequestLimit', DEFAULT_DAILY_REQUESTS);
  if (store.requestsSince(now - DAY_MS) >= limit) {
    throw new ProviderError(`That's ${limit} requests in a day, which is the safety limit. Try again later, or raise it under You, then Setup.`);
  }
}
