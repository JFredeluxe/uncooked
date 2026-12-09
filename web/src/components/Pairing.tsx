import { Button } from '@onlymoein/liquidglass';
import { useState, type FormEvent } from 'react';
import { android } from '../android.ts';
import { api, errorText } from '../api.ts';
import { guessDeviceName } from '../format.ts';
import { VERSION_LABEL } from '../version.ts';
import { LyraMark, Pane } from './ui.tsx';

/** Pulls a code out of a pairing link, then removes it from the address bar. */
export function takeLinkCode(): string {
  const code = new URLSearchParams(location.hash.slice(1)).get('pair') ?? '';
  if (code) history.replaceState(null, '', location.pathname);
  return code;
}

const tidy = (raw: string) => {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
};

export function Pairing({ linkCode, onPaired }: { linkCode: string; onPaired: () => void }) {
  const [code, setCode] = useState(tidy(linkCode));
  const [name, setName] = useState(guessDeviceName);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('POST', '/api/pair', { code, name });
      onPaired();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  };

  return (
    <main className="gate">
      <LyraMark size={104} />
      <h1>Uncooked</h1>
      <p className="muted">Pair this device to start texting Lyra.</p>
      <Pane className="gate-card">
        <form className="stack" onSubmit={submit}>
          <label className="field">
            Pairing code
            <input
              className="field-input code" value={code} onChange={(e) => setCode(tidy(e.target.value))}
              placeholder="XXXX-XXXX" autoComplete="off" autoCapitalize="characters" spellCheck={false} required
            />
          </label>
          <label className="field">
            Name for this device
            <input className="field-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <Button type="submit" variant="filled" size="large" disabled={busy || code.length < 9 || !name.trim()}>
            {busy ? 'Pairing…' : 'Pair device'}
          </Button>
          {android && (
            <button type="button" className="text-button" onClick={() => android!.changeServer()}>Change server</button>
          )}
        </form>
      </Pane>
      <p className="muted small gate-help">
        Get a code from You, then Devices, on a device that is already paired. Setting up for the first time? Your
        server prints one when it starts.
      </p>
      <p className="muted small">{VERSION_LABEL}</p>
    </main>
  );
}
