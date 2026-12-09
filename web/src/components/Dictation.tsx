// Voice notes: talk, and the words land in the message box to check before sending.
import { useEffect, useRef, useState } from 'react';
import { api, errorText } from '../api.ts';
import { Mic, unlockAudio } from '../call/audio.ts';
import { countdown } from '../format.ts';
import { Icon } from '../icons.tsx';
import { useToast } from './ui.tsx';

export type DictationState = 'off' | 'starting' | 'recording' | 'writing';

export function useDictation(onText: (text: string) => void) {
  const toast = useToast();
  const [state, setState] = useState<DictationState>('off');
  const [startedAt, setStartedAt] = useState(0);
  const level = useRef<HTMLElement>(null);
  const mic = useRef<Mic | null>(null);
  const done = useRef<AbortController | null>(null);
  // Bumped when a recording is thrown away, so late results are ignored.
  const run = useRef(0);

  const close = () => {
    mic.current?.close();
    mic.current = null;
    done.current = null;
  };

  const cancel = () => {
    run.current++;
    done.current?.abort();
    close();
    setState('off');
  };

  useEffect(() => () => {
    run.current++;
    close();
  }, []);

  const start = async () => {
    const mine = ++run.current;
    setState('starting');
    try {
      await unlockAudio();
      const opened = await Mic.open();
      if (mine !== run.current) return opened.close();
      mic.current = opened;
      opened.onLevel = (value) => level.current?.style.setProperty('--level', String(Math.min(1, value * 9)));
      done.current = new AbortController();
      setStartedAt(Date.now());
      setState('recording');
      const recording = await opened.record(done.current.signal);
      if (mine !== run.current) return;
      close();
      setState('writing');
      const { text } = await api<{ text: string }>('POST', '/api/voice/hear', recording);
      if (mine !== run.current) return;
      if (text) onText(text);
      else toast("Didn't catch any words. Try again.");
      setState('off');
    } catch (error) {
      if (mine !== run.current) return;
      close();
      setState('off');
      toast(error instanceof Error && error.name === 'Error' ? error.message.replace(', then call again', ', then try again') : errorText(error));
    }
  };

  return { state, startedAt, level, start, cancel, finish: () => done.current?.abort() };
}

export function DictationBar({ dictation, now }: { dictation: ReturnType<typeof useDictation>; now: number }) {
  const recording = dictation.state === 'recording';
  return (
    <div className="input-row dictating" role="status">
      <button type="button" className="round-button" aria-label="Cancel voice note" onClick={dictation.cancel}>
        <Icon name="close" size={18} />
      </button>
      <span className="dictation-status">
        {recording ? (
          <>
            <i className="record-dot" aria-hidden="true" />
            <span>{countdown(Math.max(0, Math.floor((now - dictation.startedAt) / 1000)) * 1000)}</span>
            <span className="meter" aria-hidden="true"><i ref={dictation.level} /></span>
          </>
        ) : (
          <span className="muted">{dictation.state === 'writing' ? 'Writing it down…' : 'Opening the mic…'}</span>
        )}
      </span>
      <button type="button" className="round-button filled" aria-label="Done talking" onClick={dictation.finish} disabled={!recording}>
        <Icon name="check" size={18} />
      </button>
    </div>
  );
}
