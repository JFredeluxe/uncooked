import { useState, type FormEvent } from 'react';
import { android } from '../android.ts';
import { api, errorText } from '../api.ts';
import { guessDeviceName } from '../format.ts';
import { VERSION_LABEL } from '../version.ts';
import { Orb } from './ui.tsx';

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
      <form className="gate-card" onSubmit={submit}>
        <Orb size={72} />
        <h1>Uncooked</h1>
        <p className="muted">Pair this device to start texting Lyra.</p>
        <label className="field">
          Pairing code
          <input
            className="code" value={code} onChange={(e) => setCode(tidy(e.target.value))}
            placeholder="XXXX-XXXX" autoComplete="off" autoCapitalize="characters" spellCheck={false} required
          />
        </label>
        <label className="field">
          Name for this device
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy || code.length < 9 || !name.trim()}>
          {busy ? 'Pairing…' : 'Pair device'}
        </button>
        <p className="muted small">
          Get a code from Admin on a device that is already paired. Setting up for the first time? Your server prints
          one when it starts.
        </p>
        {android && (
          <button type="button" className="pill" onClick={() => android!.changeServer()}>Change server</button>
        )}
        <p className="muted small">{VERSION_LABEL}</p>
      </form>
    </main>
  );
}
