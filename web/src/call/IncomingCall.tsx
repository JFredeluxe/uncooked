import { Button } from '@onlymoein/liquidglass';
import { useEffect } from 'react';
import { LyraMark, Sky } from '../components/ui.tsx';
import { Icon } from '../icons.tsx';
import type { Call } from '../types.ts';
import { startRinging } from './audio.ts';

export function IncomingCall({ call, heat, onAnswer, onDecline }: {
  call: Call; heat: number; onAnswer: () => void; onDecline: () => void;
}) {
  useEffect(() => startRinging(), [call.id]);
  return (
    <>
      <Sky heat={heat} />
      <div className="full-screen" role="alertdialog" aria-modal="true" aria-label="Lyra is calling">
        <header>
          <h2>Lyra</h2>
          <span className="muted">is calling you</span>
        </header>
        <div className="call-mark ringing"><LyraMark size={168} heat={heat} /></div>
        <p className="call-phase">{call.reason ? `About ${call.reason}` : ''}</p>
        <div className="captions" />
        <div className="call-buttons">
          <div>
            <Button
              className="round hang-up" variant="filled" tint="#e5484d" onClick={onDecline} aria-label="Decline"
              icon={<Icon name="phone" size={28} />}
            />
            <span className="small">Decline</span>
          </div>
          <div>
            <Button
              className="round answer" variant="filled" tint="#2fb36b" onClick={onAnswer} aria-label="Answer"
              icon={<Icon name="phone" size={28} />}
            />
            <span className="small">Answer</span>
          </div>
        </div>
      </div>
    </>
  );
}
