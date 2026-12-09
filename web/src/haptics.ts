// A short buzz for the few moments that deserve one: ticking something off, sending a
// message, finishing a call. Only on phones and tablets, only if the device lets web pages
// vibrate (the Android app and Chrome on Android do), and it can be switched off per device.
const KEY = 'uncooked.haptics';

/** Whether this device can buzz at all. Computers expose the call but have nothing to buzz. */
export const hapticsAvailable = (): boolean =>
  typeof navigator !== 'undefined' && 'vibrate' in navigator && matchMedia('(pointer: coarse)').matches;

export function hapticsOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setHaptics(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {
    // The setting just does not stick in a private window.
  }
}

const PATTERNS = { tap: 8, done: [10, 40, 14], hangup: 18 } as const;

export function haptic(kind: keyof typeof PATTERNS = 'tap'): void {
  if (!hapticsAvailable() || !hapticsOn()) return;
  try {
    navigator.vibrate(PATTERNS[kind] as number | number[]);
  } catch {
    // Browsers only allow it right after a tap. Nothing to do if it says no.
  }
}
