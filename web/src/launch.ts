// Ways into the app other than opening it: a home screen shortcut ("/?do=call"),
// or, in the Android app, something shared to Uncooked.
import { useEffect, useRef } from 'react';
import { android, type Launch } from './android.ts';

export interface Opened {
  do?: Launch['do'];
  text?: string;
  files: File[];
}

const isAction = (value: unknown): value is Launch['do'] => value === 'call' || value === 'focus' || value === 'list';

/** Read once, before pairing or anything else touches the address bar. */
function takeAddressAction(): Launch['do'] {
  const wanted = new URLSearchParams(location.search).get('do');
  if (wanted === null) return undefined;
  history.replaceState(null, '', location.pathname + location.hash);
  return isAction(wanted) ? wanted : undefined;
}

let fromAddress = takeAddressAction();

function toFile({ type, data }: { type: string; data: string }, index: number): File {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return new File([bytes], `shared-${index + 1}`, { type });
}

function fromPhone(): Opened | null {
  const raw = android?.takeLaunch?.();
  if (!raw) return null;
  try {
    const launch = JSON.parse(raw) as Launch;
    return {
      do: isAction(launch.do) ? launch.do : undefined,
      text: launch.text?.slice(0, 8000),
      files: (launch.images ?? []).map(toFile),
    };
  } catch {
    return null;
  }
}

export function useLaunch(handle: (opened: Opened) => void): void {
  const latest = useRef(handle);
  latest.current = handle;
  useEffect(() => {
    const check = () => {
      const opened = fromPhone();
      if (opened) latest.current(opened);
    };
    if (fromAddress) latest.current({ do: fromAddress, files: [] });
    fromAddress = undefined;
    check();
    window.addEventListener('uncooked:launch', check);
    return () => window.removeEventListener('uncooked:launch', check);
  }, []);
}
