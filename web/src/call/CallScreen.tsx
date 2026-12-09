import { Button } from '@onlymoein/liquidglass';
import { useEffect, useRef, useState } from 'react';
import { api, errorText } from '../api.ts';
import { LyraMark, Sky } from '../components/ui.tsx';
import { Icon } from '../icons.tsx';
import type { Lyra } from '../useLyra.ts';
import { Mic, play } from './audio.ts';
import { nextChunk } from './speech.ts';

type Phase = 'connecting' | 'talking' | 'listening' | 'thinking' | 'problem';

const LABELS: Record<Phase, string> = {
  connecting: 'Connecting…',
  talking: 'Lyra is talking',
  listening: 'Listening',
  thinking: 'Thinking…',
  problem: 'Call problem',
};

const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

async function voiceOf(text: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch('/api/voice/say', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
    signal,
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? "Lyra's voice didn't come through.");
  }
  return response.arrayBuffer();
}

const clockTime = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

export function CallScreen({ lyra, opening, heat, onEnd }: { lyra: Lyra; opening: string; heat: number; onEnd: () => void }) {
  const [phase, setPhase] = useState<Phase>('connecting');
  const [heard, setHeard] = useState('');
  const [said, setSaid] = useState('');
  const [problem, setProblem] = useState('');
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const mic = useRef<Mic | null>(null);
  const orb = useRef<HTMLDivElement>(null);
  const latest = useRef(lyra);
  latest.current = lyra;

  useEffect(() => {
    const timer = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    // Keep the screen on, or the phone would suspend the call.
    const lock = navigator.wakeLock?.request('screen').catch(() => null);
    return () => {
      window.clearInterval(timer);
      void lock?.then((held) => held?.release());
    };
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;

    const say = async (text: string) => {
      setPhase('talking');
      setSaid(text);
      await play(await voiceOf(text, signal), signal);
    };

    /** Speaks the reply to message `after` sentence by sentence as it is written. */
    const speakReply = async (after: number) => {
      let spoken = 0;
      let waited = 0;
      let shown = '';
      while (!signal.aborted) {
        const reply = latest.current.messages.find((m) => m.role === 'assistant' && m.seq > after);
        if (!reply) {
          if ((waited += 100) > 60_000) throw new Error('Lyra took too long to answer.');
          await pause(100);
          continue;
        }
        const done = reply.status !== 'streaming';
        const { chunk, end } = nextChunk(reply.text, spoken, done);
        spoken = end;
        if (chunk) {
          shown = `${shown} ${chunk}`.trim();
          setPhase('talking');
          setSaid(shown);
          await play(await voiceOf(chunk, signal), signal);
          continue;
        }
        if (done) {
          if (reply.status === 'error') throw new Error(reply.error ?? 'That reply failed.');
          if (!shown && reply.actions.length) await say('Done.');
          return;
        }
        await pause(100);
      }
    };

    const run = async () => {
      setProblem('');
      setPhase('connecting');
      const line = await Mic.open();
      if (signal.aborted) return line.close();
      mic.current = line;
      line.onLevel = (level) => orb.current?.style.setProperty('--level', String(Math.min(1, level * 8)));
      await say(opening);
      while (!signal.aborted) {
        setPhase('listening');
        const recording = await line.listen(signal);
        if (!recording) return;
        setPhase('thinking');
        const { text } = await api<{ text: string }>('POST', '/api/voice/hear', recording);
        if (signal.aborted) return;
        if (!text) continue;
        setHeard(text);
        setSaid('');
        const message = await latest.current.sendSpoken(text);
        await speakReply(message.seq);
      }
    };

    run().catch((error: unknown) => {
      if (signal.aborted) return;
      mic.current?.close();
      mic.current = null;
      setProblem(error instanceof Error && error.name === 'Error' ? error.message : errorText(error));
      setPhase('problem');
    });

    return () => {
      abort.abort();
      mic.current?.close();
      mic.current = null;
    };
  }, [opening, attempt]);

  const toggleMute = () => {
    if (mic.current) mic.current.muted = !muted;
    setMuted(!muted);
  };

  return (
    <>
      <Sky heat={heat} />
      <div className="full-screen" role="dialog" aria-modal="true" aria-label="Call with Lyra">
        <header>
          <h2>Lyra</h2>
          <span className="muted">{clockTime(seconds)}</span>
        </header>
        <div className={`call-mark ${phase}`} ref={orb}>
          <button type="button" aria-label="Send what you said now" onClick={() => mic.current?.sendNow()} disabled={phase !== 'listening'}>
            <LyraMark size={168} heat={heat} />
          </button>
        </div>
        <p className="call-phase" role="status">{muted && phase === 'listening' ? 'Muted' : LABELS[phase]}</p>
        <div className="captions">
          {phase === 'problem' ? (
            <>
              <p className="error">{problem}</p>
              <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
            </>
          ) : (
            <>
              {heard && <p className="muted">You: {heard}</p>}
              {said && <p>{said}</p>}
            </>
          )}
        </div>
        <div className="call-buttons">
          <Button
            className={muted ? 'round on' : 'round'} aria-pressed={muted} onClick={toggleMute} aria-label="Mute"
            icon={<Icon name={muted ? 'micOff' : 'mic'} size={26} />}
          />
          <Button
            className="round hang-up" variant="filled" tint="#e5484d" onClick={onEnd} aria-label="Hang up"
            icon={<Icon name="phone" size={28} />}
          />
        </div>
      </div>
    </>
  );
}
