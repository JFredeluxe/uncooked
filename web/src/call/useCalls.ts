// Which call screen, if any, should be showing.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from '../api.ts';
import type { Lyra } from '../useLyra.ts';
import { syncAlerts } from './alerts.ts';
import { haptic } from '../haptics.ts';
import { unlockAudio } from './audio.ts';

const HELLO = "hey! what's up?";

/** A notification's "Answer" button opens the app with the call id in the address. */
function takeAnswerLink(): string {
  const id = new URLSearchParams(location.hash.slice(1)).get('answer') ?? '';
  if (id) history.replaceState(null, '', location.pathname);
  return id;
}

let wanted = takeAnswerLink();

export function useCalls(lyra: Lyra, toast: (message: string) => void) {
  /** What Lyra opens with, while a call is live. */
  const [opening, setOpening] = useState<string | null>(null);
  const [answerId, setAnswerId] = useState(wanted);
  const answering = useRef(false);
  /** The history entry for the call that is happening, so hanging up can close it. */
  const live = useRef('');
  const { ringing, pushKey } = lyra;

  useEffect(() => {
    if (pushKey) syncAlerts(pushKey);
  }, [pushKey]);

  const answer = useCallback(async () => {
    if (!ringing || answering.current) return;
    answering.current = true;
    try {
      await unlockAudio();
      const result = await api<{ opening: string; call: { id: string } }>('POST', `/api/calls/${ringing.id}/answer`);
      live.current = result.call.id;
      setOpening(result.opening);
    } catch (error) {
      toast(errorText(error));
    } finally {
      answering.current = false;
    }
  }, [ringing, toast]);

  const decline = useCallback(() => {
    if (ringing) api('POST', `/api/calls/${ringing.id}/decline`).catch((error) => toast(errorText(error)));
  }, [ringing, toast]);

  const start = useCallback(async () => {
    await unlockAudio();
    // Only for the history: if this fails the call still goes ahead.
    live.current = await api<{ call: { id: string } }>('POST', '/api/calls/live').then((r) => r.call.id, () => '');
    setOpening(HELLO);
  }, []);

  useEffect(() => {
    const listen = (event: MessageEvent<{ type?: string; id?: string }>) => {
      if (event.data?.type === 'answer' && event.data.id) setAnswerId(event.data.id);
    };
    // The Android app sends this when Answer is tapped on its own call screen.
    const native = (event: Event) => setAnswerId(String((event as CustomEvent).detail));
    navigator.serviceWorker?.addEventListener('message', listen);
    window.addEventListener('uncooked:answer', native);
    return () => {
      navigator.serviceWorker?.removeEventListener('message', listen);
      window.removeEventListener('uncooked:answer', native);
    };
  }, []);

  // They already tapped Answer on the notification, so pick up if sound is allowed.
  useEffect(() => {
    if (!answerId || ringing?.id !== answerId) return;
    wanted = '';
    setAnswerId('');
    void unlockAudio().then((canPlay) => {
      if (canPlay) void answer();
    });
  }, [answerId, ringing, answer]);

  const end = useCallback(() => {
    haptic('hangup');
    const id = live.current;
    live.current = '';
    if (id) api('POST', `/api/calls/${id}/end`).catch(() => {});
    setOpening(null);
  }, []);
  return { opening, incoming: opening === null ? ringing : null, start, answer, decline, end };
}
