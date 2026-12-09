import { useEffect } from 'react';
import { Orb } from '../components/ui.tsx';
import { Icon } from '../icons.tsx';
import type { Call } from '../types.ts';
import { startRinging } from './audio.ts';

export function IncomingCall({ call, onAnswer, onDecline }: { call: Call; onAnswer: () => void; onDecline: () => void }) {
  useEffect(() => startRinging(), [call.id]);
  return (
    <div className="call-screen incoming" role="alertdialog" aria-modal="true" aria-label="Lyra is calling">
      <header>
        <h2>Lyra</h2>
        <span className="muted">is calling you</span>
      </header>
      <div className="call-orb ringing"><Orb size={150} /></div>
      <p className="call-phase">{call.reason ? `About ${call.reason}` : ''}</p>
      <div className="captions" />
      <div className="call-buttons">
        <div>
          <button type="button" className="round hang-up" onClick={onDecline} aria-label="Decline"><Icon name="phone" size={26} /></button>
          <span className="small">Decline</span>
        </div>
        <div>
          <button type="button" className="round answer" onClick={onAnswer} aria-label="Answer"><Icon name="phone" size={26} /></button>
          <span className="small">Answer</span>
        </div>
      </div>
    </div>
  );
}
