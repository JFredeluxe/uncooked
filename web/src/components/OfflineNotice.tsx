// A quiet line at the top when the server cannot be reached.
import { useEffect, useState } from 'react';
import { clock } from '../format.ts';

/** Shown for a saved copy straight away, and for a dropped connection only if it stays down a few seconds. */
export function OfflineNotice({ stale, connected }: { stale: number | null; connected: boolean }) {
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (connected) return setDown(false);
    const timer = window.setTimeout(() => setDown(true), 8000);
    return () => window.clearTimeout(timer);
  }, [connected]);

  if (stale === null && !down) return null;
  return (
    <p className="offline" role="status">
      {stale !== null
        ? `Offline. Showing what was here at ${clock(stale)}. It catches up when your server is back.`
        : 'Reconnecting to your server…'}
    </p>
  );
}
