import { useEffect, useState, useSyncExternalStore } from 'react';

/** The current time, refreshed every `every` milliseconds. */
export function useNow(every: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(timer);
  }, [every]);
  return now;
}

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const list = matchMedia(query);
      list.addEventListener('change', changed);
      return () => list.removeEventListener('change', changed);
    },
    () => matchMedia(query).matches,
  );
}

export type StartOn = 'today' | 'chat';
const START_KEY = 'uncooked.start';

/** Which screen the app opens on. Kept per device. */
export function startScreen(): StartOn {
  try {
    return localStorage.getItem(START_KEY) === 'chat' ? 'chat' : 'today';
  } catch {
    return 'today';
  }
}

export function saveStartScreen(value: StartOn): void {
  try {
    localStorage.setItem(START_KEY, value);
  } catch {
    // Private windows can refuse; the app just opens on Today.
  }
}
