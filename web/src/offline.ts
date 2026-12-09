// The last thing the server told this device, kept so the app can still open and show it when
// the server is asleep or the phone has no signal. It is read-only: nothing typed while offline
// is lost (a text waits with a Retry), but nothing changes on the server until it is back.
//
// It lives in this app's own storage on this device, goes with it when the app is removed, and
// is thrown away the moment the server says this device is no longer paired.
import type { Snapshot } from './types.ts';
import { VERSION_LABEL } from './version.ts';

const KEY = 'uncooked.snapshot';
/** Enough to read back through, small enough to always fit. */
const KEEP_MESSAGES = 120;

export interface Saved {
  savedAt: number;
  state: Snapshot;
}

export function saveSnapshot(state: Snapshot, now = Date.now()): void {
  try {
    const trimmed: Snapshot = { ...state, messages: state.messages.slice(-KEEP_MESSAGES), ringing: null, busy: false };
    localStorage.setItem(KEY, JSON.stringify({ version: VERSION_LABEL, savedAt: now, state: trimmed }));
  } catch {
    // Storage can be full or refused in a private window. The app works fine without a copy.
  }
}

export function loadSnapshot(): Saved | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { version?: string; savedAt?: number; state?: Snapshot };
    // A copy from another version of the app may not have the fields this one expects.
    if (saved.version !== VERSION_LABEL || typeof saved.savedAt !== 'number' || !saved.state) return null;
    const { state } = saved;
    if (!state.device || !Array.isArray(state.tasks) || !Array.isArray(state.messages)) return null;
    return { savedAt: saved.savedAt, state };
  } catch {
    return null;
  }
}

export function forgetSnapshot(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to remove.
  }
}
