// Texting Lyra. Messages scroll underneath the glass bars at the top and bottom.
import { Button, Glass } from '@onlymoein/liquidglass';
import { useEffect, useRef, useState, type Dispatch, type DragEvent, type SetStateAction } from 'react';
import { Composer, type Chip, type Tray } from '../components/Composer.tsx';
import { Messages } from '../components/Messages.tsx';
import { LyraMark, RouteBadge } from '../components/ui.tsx';
import { Icon } from '../icons.tsx';
import type { Lyra } from '../useLyra.ts';

interface Props {
  lyra: Lyra;
  heat: number;
  tray: Tray;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  /** Missing on wide screens, where the chat is always showing. */
  onBack?: () => void;
  onCall: () => void;
  onPickModel: () => void;
  onKeys: () => void;
  onLockIn: () => void;
  onOpenPhoto: (url: string) => void;
}

function Empty({ lyra, heat, tray, onKeys, onLockIn }: Pick<Props, 'lyra' | 'heat' | 'tray' | 'onKeys' | 'onLockIn'>) {
  const hasKey = lyra.keys.mistral || lyra.keys.openrouter;
  const starters: Chip[] = [
    { icon: 'photo', label: 'Send a syllabus or bill', run: tray.pick },
    { icon: 'spark', label: 'Get me organized', run: () => lyra.send('help me get organized this week') },
    { icon: 'timer', label: 'Help me lock in', run: onLockIn },
  ];
  return (
    <div className="welcome">
      <LyraMark size={96} heat={heat} />
      {hasKey ? (
        <>
          <h2>hey, it's Lyra</h2>
          <p className="muted">text me what's on your plate. i keep track, remind you, and call when it matters.</p>
          <div className="starters">
            {starters.map((starter) => (
              <button type="button" key={starter.label} onClick={starter.run}>
                <Icon name={starter.icon} size={18} /> {starter.label}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <h2>Lyra is asleep</h2>
          <p className="muted">Add your Mistral or OpenRouter key and she can start texting.</p>
          <Button variant="filled" onClick={onKeys}>Add a key</Button>
        </>
      )}
    </div>
  );
}

export function Chat(props: Props) {
  const { lyra, heat, tray, draft, setDraft, onBack, onCall, onPickModel, onKeys, onLockIn, onOpenPhoto } = props;
  const { model } = lyra;
  const [dragging, setDragging] = useState(false);
  const root = useRef<HTMLElement>(null);
  const foot = useRef<HTMLDivElement>(null);

  // The messages need to know how tall the bottom bar is right now.
  useEffect(() => {
    const el = foot.current!;
    const watcher = new ResizeObserver(() => root.current?.style.setProperty('--foot', `${el.offsetHeight}px`));
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);

  const chips: Chip[] = lyra.messages.length === 0 ? [] : [
    ...(heat >= 2 ? [{ icon: 'spark', label: 'Uncook me', run: () => lyra.send('uncook me: help me get through what is due, in order') } as const] : []),
    { icon: 'calendar', label: "What's due?", run: () => lyra.send("what's due soon?") },
    { icon: 'sun', label: 'Plan my day', run: () => lyra.send('help me plan my day') },
  ];

  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

  return (
    <main
      className="chat" ref={root} aria-label="Chat"
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDragging(false);
        void tray.add(event.dataTransfer.files);
      }}
    >
      <Messages
        messages={lyra.messages} pending={lyra.pending} tasks={lyra.tasks} calls={lyra.upcomingCalls}
        memories={lyra.memories} pendingMemories={lyra.pendingMemories} proposals={lyra.proposals} routines={lyra.routines}
        onOpenPhoto={onOpenPhoto} onResend={lyra.resend} onDiscard={lyra.discard}
        empty={<Empty lyra={lyra} heat={heat} tray={tray} onKeys={onKeys} onLockIn={onLockIn} />}
      />

      <header className="chat-head">
        {onBack && <Button icon={<Icon name="back" size={22} />} aria-label="Back" onClick={onBack} />}
        <Glass className="who">
          <LyraMark size={34} heat={heat} />
          <span className="who-text">
            <h2>Lyra</h2>
            <span className="presence" role="status">
              {lyra.connected ? (lyra.busy ? 'typing…' : 'online') : 'reconnecting…'}
            </span>
          </span>
          <button
            type="button" className="model-button" aria-haspopup="dialog"
            aria-label={model ? `Change model. Current model: ${model.name}` : 'Choose a model'}
            onClick={onPickModel}
          >
            {model && <RouteBadge route={model.route} />}
            <span className="model-current">{model?.name ?? 'No model'}</span>
            <Icon name="down" size={12} />
          </button>
        </Glass>
        <Button icon={<Icon name="phone" size={20} />} aria-label="Call Lyra" onClick={onCall} />
      </header>

      <div className="chat-foot" ref={foot}>
        <Composer
          tray={tray} model={model} busy={lyra.busy} text={draft} setText={setDraft} chips={chips}
          onSend={lyra.send} onSwitchModel={onPickModel}
        />
      </div>
      {dragging && <div className="drop-zone">Drop photos to attach</div>}
    </main>
  );
}
