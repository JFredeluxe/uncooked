import QRCode from 'qrcode';
import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { android, type RingState } from '../android.ts';
import { api, errorText } from '../api.ts';
import { alertsAllowed, alertsSupported, enableAlerts } from '../call/alerts.ts';
import { dayName, dueLabel, timeZone } from '../format.ts';
import { Icon } from '../icons.tsx';
import { installer, isInstalled } from '../install.ts';
import type { Call, Catalog, Device, Keys, Memory, Route, Routines, Spend } from '../types.ts';
import { VERSION_LABEL } from '../version.ts';
import { ConfirmButton, Modal, RouteBadge, useToast } from './ui.tsx';

const PROVIDERS: { route: Route; name: string }[] = [
  { route: 'mistral', name: 'Mistral' },
  { route: 'openrouter', name: 'OpenRouter' },
];

function KeyRow({ route, name, saved }: { route: Route; name: string; saved: { last4: string } | null }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const close = () => {
    setEditing(false);
    setValue('');
    setError('');
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { verified } = await api<{ verified: boolean }>('PUT', `/api/keys/${route}`, { key: value });
      toast(verified ? `${name} key saved` : `Saved, but ${name} couldn't be reached to check it.`);
      close();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const remove = () => api('DELETE', `/api/keys/${route}`).catch((failure) => toast(errorText(failure)));

  return (
    <li className="row">
      {editing ? (
        <form className="key-form" onSubmit={save}>
          <input
            type="password" value={value} onChange={(e) => setValue(e.target.value)} autoFocus autoComplete="off"
            placeholder={`Paste your ${name} key`} aria-label={`${name} API key`} required
          />
          <button className="pill" disabled={busy || value.trim().length < 8}>{busy ? 'Checking…' : 'Save'}</button>
          <button type="button" className="pill" onClick={close}>Cancel</button>
          {error && <p className="error small" role="alert">{error}</p>}
        </form>
      ) : (
        <>
          <RouteBadge route={route} />
          <span className="grow">
            {name}
            <span className="small muted block">{saved ? `Saved, ends in ${saved.last4}` : 'Not added'}</span>
          </span>
          {saved && (
            <ConfirmButton className="pill quiet" label={`Remove ${name} key`} confirm="Remove?" onConfirm={remove}>
              Remove
            </ConfirmButton>
          )}
          <button type="button" className="pill" aria-label={`${saved ? 'Replace' : 'Add'} ${name} key`} onClick={() => setEditing(true)}>
            {saved ? 'Replace' : 'Add'}
          </button>
        </>
      )}
    </li>
  );
}

function Models({ catalog, reload }: { catalog: Catalog | null; reload: () => Promise<void> }) {
  const toast = useToast();
  const [route, setRoute] = useState<Route>('mistral');
  const [id, setId] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const count = catalog?.groups.reduce((sum, g) => sum + g.models.length, 0) ?? 0;

  const refresh = async () => {
    setRefreshing(true);
    try {
      await api('GET', '/api/models?refresh=1');
      await reload();
      toast('Model list updated');
    } catch (error) {
      toast(errorText(error));
    } finally {
      setRefreshing(false);
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('POST', '/api/models/custom', { route, id: id.trim() });
      setId('');
      toast('Model added. Pick it from the top of the chat.');
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <ul className="panel">
      <li className="row">
        <span className="grow">
          {count} models available
          <span className="small muted block">Pick one from the top of the chat.</span>
        </span>
        <button type="button" className="pill" onClick={refresh} disabled={refreshing}>
          <Icon name="refresh" size={13} /> {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </li>
      {catalog?.custom.map((model) => (
        <li className="row" key={`${model.route}:${model.id}`}>
          <RouteBadge route={model.route} />
          <span className="grow mono">{model.id}</span>
          <button
            type="button" className="pill" aria-label={`Remove model ${model.id}`}
            onClick={() => api('DELETE', '/api/models/custom', model).catch((e) => toast(errorText(e)))}
          >
            Remove
          </button>
        </li>
      ))}
      <li className="row">
        <form className="model-form" onSubmit={add}>
          <label className="small muted" htmlFor="custom-id">Add a model by its ID</label>
          <div>
            <select value={route} onChange={(e) => setRoute(e.target.value as Route)} aria-label="Which key it runs on">
              {PROVIDERS.map((p) => <option key={p.route} value={p.route}>{p.name}</option>)}
            </select>
            <input
              id="custom-id" value={id} onChange={(e) => setId(e.target.value)} spellCheck={false} autoCapitalize="none"
              placeholder={route === 'mistral' ? 'model ID' : 'maker/model'}
            />
            <button className="pill" disabled={id.trim().length < 2}>Add</button>
          </div>
        </form>
      </li>
    </ul>
  );
}

function Spending({ spend }: { spend: Spend }) {
  const toast = useToast();
  const [cap, setCap] = useState(spend.cap === null ? '' : String(spend.cap));
  useEffect(() => setCap(spend.cap === null ? '' : String(spend.cap)), [spend.cap]);
  const parsed = cap.trim() === '' ? null : Number(cap);
  const valid = parsed === null || (Number.isFinite(parsed) && parsed >= 0);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('PUT', '/api/settings', { spendCap: parsed });
      toast(parsed === null ? 'Cap removed' : `Cap set to $${parsed.toFixed(2)} a month`);
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <ul className="panel">
      <li className="row">
        <span className="grow">This month</span>
        <span>about ${spend.spent.toFixed(spend.spent > 0 && spend.spent < 1 ? 4 : 2)}</span>
      </li>
      <li className="row">
        <form className="cap-form" onSubmit={save}>
          <label htmlFor="cap" className="grow">Monthly cap in dollars</label>
          <input id="cap" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} placeholder="None" />
          <button className="pill" disabled={!valid || parsed === spend.cap}>Save</button>
        </form>
      </li>
    </ul>
  );
}

interface Invite {
  code: string;
  url: string;
  expiresAt: number;
  qr: string;
}

function Devices({ revision }: { revision: number }) {
  const toast = useToast();
  const [devices, setDevices] = useState<(Device & { current: boolean })[]>([]);
  const [invite, setInvite] = useState<Invite | null>(null);

  const load = useCallback(() => {
    api<{ devices: (Device & { current: boolean })[] }>('GET', '/api/devices')
      .then((data) => setDevices(data.devices))
      .catch(() => {});
  }, []);

  useEffect(load, [load, revision]);
  // The code is used up once another device pairs.
  const count = devices.length;
  useEffect(() => setInvite(null), [count]);
  useEffect(() => {
    if (!invite) return;
    const timer = window.setTimeout(() => setInvite(null), Math.max(0, invite.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [invite]);

  const create = async () => {
    try {
      const next = await api<Omit<Invite, 'qr'>>('POST', '/api/devices/invite');
      const qr = await QRCode.toDataURL(next.url, { margin: 2, width: 360, color: { dark: '#121020', light: '#ffffff' } });
      setInvite({ ...next, qr });
    } catch (error) {
      toast(errorText(error));
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(invite!.url);
      toast('Link copied');
    } catch {
      toast("Couldn't copy. Select the link and copy it yourself.");
    }
  };

  return (
    <>
      <ul className="panel">
        {devices.map((device) => (
          <li className="row" key={device.id}>
            <span className="grow">
              {device.name}
              <span className="small muted block">
                {device.current ? 'This device' : `Last used ${dayName(new Date(device.lastSeen)).toLowerCase()}`}
              </span>
            </span>
            <ConfirmButton
              className="pill" label={`Remove ${device.name}`} confirm={device.current ? 'Sign out?' : 'Remove?'}
              onConfirm={() => api('DELETE', `/api/devices/${device.id}`).then(
                () => (device.current ? window.location.reload() : load()),
                (error) => toast(errorText(error)),
              )}
            >
              Remove
            </ConfirmButton>
          </li>
        ))}
      </ul>
      {invite ? (
        <div className="invite panel">
          <p>On your other device, scan this or open the link.</p>
          <img src={invite.qr} width="180" height="180" alt="QR code that pairs a new device" />
          <p className="big-code">{invite.code}</p>
          <p className="link">{invite.url}</p>
          <p className="small muted">Works once, for 10 minutes.</p>
          <div className="actions">
            <button type="button" className="pill" onClick={copy}>Copy link</button>
            <button type="button" className="pill" onClick={() => setInvite(null)}>Done</button>
          </div>
        </div>
      ) : (
        <button type="button" className="primary" onClick={create}>Pair a new device</button>
      )}
    </>
  );
}

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button type="button" className="switch" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}>
      <i aria-hidden="true" />
    </button>
  );
}

const LEADS = [
  { value: 0, name: 'At the time' },
  { value: 10, name: '10 minutes before' },
  { value: 30, name: '30 minutes before' },
  { value: 60, name: '1 hour before' },
  { value: 1440, name: '1 day before' },
] as const;

function RoutineRows({ routines }: { routines: Routines }) {
  const toast = useToast();
  const { dailyCall, reminders } = routines;
  const [time, setTime] = useState(dailyCall.time);
  useEffect(() => setTime(dailyCall.time), [dailyCall.time]);
  const save = (change: Partial<Routines>) =>
    api('PUT', '/api/routines', { ...change, timeZone: timeZone() }).catch((error) => toast(errorText(error)));
  // Saved once the picking is finished, not on every digit typed.
  const saveTime = () => {
    if (time && time !== dailyCall.time) void save({ dailyCall: { on: dailyCall.on, time } });
  };

  return (
    <ul className="panel">
      <li className="row">
        <span className="grow">
          Daily rundown call
          <span className="small muted block">Lyra rings and tells you what's due.</span>
        </span>
        <input
          type="time" className="time" value={time} aria-label="Time of the daily call"
          onChange={(e) => setTime(e.target.value)} onBlur={saveTime} onKeyDown={(e) => e.key === 'Enter' && saveTime()}
        />
        <Switch on={dailyCall.on} label="Daily rundown call" onChange={(on) => void save({ dailyCall: { on, time: time || dailyCall.time } })} />
      </li>
      <li className="row">
        <span className="grow">
          Reminders
          <span className="small muted block">A text and a buzz before things are due.</span>
        </span>
        <Switch on={reminders.on} label="Reminders" onChange={(on) => void save({ reminders: { ...reminders, on } })} />
      </li>
      {reminders.on && (
        <li className="row">
          <label className="grow" htmlFor="lead">Remind me</label>
          <select id="lead" value={reminders.lead} onChange={(e) => void save({ reminders: { on: true, lead: Number(e.target.value) } })}>
            {LEADS.map((lead) => <option key={lead.value} value={lead.value}>{lead.name}</option>)}
          </select>
        </li>
      )}
    </ul>
  );
}

function Memories({ memories }: { memories: Memory[] }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const add = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('POST', '/api/memories', { text: text.trim() });
      setText('');
    } catch (error) {
      toast(errorText(error));
    }
  };
  return (
    <ul className="panel">
      {memories.length === 0 && (
        <li className="row muted">Nothing yet. Tell her about your classes, work hours or people and she'll keep it.</li>
      )}
      {memories.map((memory) => (
        <li className="row" key={memory.id}>
          <span className="grow wrap">{memory.text}</span>
          <ConfirmButton
            className="icon-button quiet" label={`Forget: ${memory.text}`} confirm="Forget?"
            onConfirm={() => void api('DELETE', `/api/memories/${memory.id}`).catch((e) => toast(errorText(e)))}
          >
            <Icon name="trash" size={16} />
          </ConfirmButton>
        </li>
      ))}
      <li className="row">
        <form className="memory-form" onSubmit={add}>
          <input
            value={text} onChange={(e) => setText(e.target.value)} maxLength={200}
            placeholder="Add something she should know" aria-label="Add something Lyra should know"
          />
          <button className="pill" disabled={text.trim().length < 3}>Add</button>
        </form>
      </li>
    </ul>
  );
}

const RING_HELP: Record<RingState, string> = {
  off: 'Off. She only rings while the app is open.',
  on: 'On. Rings and reminds you, even when the app is closed.',
  notifications: 'Almost there: allow notifications.',
  fullscreen: 'Almost there: allow full-screen alerts.',
  battery: 'On, but Android may delay calls until you allow background use.',
};

/** Inside the Android app the phone itself does the ringing. */
function PhoneRing() {
  const [state, setState] = useState<RingState>(() => android!.ringState());
  useEffect(() => {
    const refresh = () => setState(android!.ringState());
    window.addEventListener('uncooked:ringing', refresh);
    return () => window.removeEventListener('uncooked:ringing', refresh);
  }, []);
  return (
    <li className="row">
      <span className="grow">
        Calls and reminders on this phone
        <span className="small muted block">{RING_HELP[state]}</span>
      </span>
      {state === 'on' ? (
        <button type="button" className="pill" onClick={() => android!.disableRinging()}>Turn off</button>
      ) : (
        <button type="button" className="pill" onClick={() => android!.enableRinging()}>
          {state === 'off' ? 'Turn on' : 'Fix'}
        </button>
      )}
    </li>
  );
}

function Calls({ pushKey, upcoming }: { pushKey: string; upcoming: Call[] }) {
  const toast = useToast();
  const [on, setOn] = useState(alertsAllowed);
  const [busy, setBusy] = useState(false);

  const enable = async () => {
    setBusy(true);
    try {
      await enableAlerts(pushKey);
      setOn(true);
      toast('Alerts are on for this device');
    } catch (error) {
      toast((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const test = () =>
    api('POST', '/api/calls', { reason: 'a test ring', inSeconds: 8 }).then(
      () => toast('Ringing in 8 seconds'),
      (error) => toast(errorText(error)),
    );

  return (
    <ul className="panel">
      {android ? <PhoneRing /> : <li className="row">
        <span className="grow">
          Alerts on this device
          <span className="small muted block">
            {!alertsSupported()
              ? 'This browser only rings while the app is open.'
              : on ? 'On. Calls and reminders arrive when the app is closed.' : 'Off. She only rings while the app is open.'}
          </span>
        </span>
        {alertsSupported() && !on && (
          <button type="button" className="pill" onClick={enable} disabled={busy || !pushKey}>Turn on</button>
        )}
      </li>}
      <li className="row">
        <span className="grow">
          Test ring
          <span className="small muted block">Close the app after tapping to try the notification.</span>
        </span>
        <button type="button" className="pill" onClick={test}>Ring me</button>
      </li>
      {upcoming.map((call) => (
        <li className="row" key={call.id}>
          <span className="grow">
            {call.reason || 'Call'}
            <span className="small muted block">{dueLabel(new Date(call.at).toISOString())}</span>
          </span>
          <button
            type="button" className="pill" aria-label={`${call.kind === 'daily' ? 'Skip' : 'Cancel'} call: ${call.reason || 'no reason'}`}
            onClick={() => api('DELETE', `/api/calls/${call.id}`).catch((e) => toast(errorText(e)))}
          >
            {call.kind === 'daily' ? 'Skip' : 'Cancel'}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Install() {
  const available = useSyncExternalStore(installer.subscribe, installer.available);
  if (android) {
    return (
      <section>
        <h3 className="section-title">This phone</h3>
        <ul className="panel">
          <li className="row">
            <span className="grow">Server<span className="small muted block">{location.host}</span></span>
            <button type="button" className="pill" onClick={() => android!.changeServer()}>Change</button>
          </li>
        </ul>
      </section>
    );
  }
  if (isInstalled()) return null;
  return (
    <section>
      <h3 className="section-title">Install the app</h3>
      <div className="panel install">
        {available ? (
          <button type="button" className="primary" onClick={() => void installer.install()}>Install Uncooked</button>
        ) : (
          <>
            <p><strong>Mac:</strong> in Safari, open the File menu and choose Add to Dock.</p>
            <p><strong>Windows:</strong> in Edge or Chrome, use the install icon in the address bar.</p>
            <p><strong>Android:</strong> in Chrome, open the menu and choose Add to Home screen.</p>
          </>
        )}
      </div>
    </section>
  );
}

function Backup() {
  // The phone app's web view cannot save files; a browser can.
  if (android) return null;
  return (
    <section>
      <h3 className="section-title">Backup</h3>
      <ul className="panel">
        <li className="row">
          <span className="grow">
            Your chat, list and memories
            <span className="small muted block">One file. API keys are not included.</span>
          </span>
          <a className="pill" href="/api/export" download>
            <Icon name="download" size={14} /> Save
          </a>
        </li>
      </ul>
    </section>
  );
}

const TABS = [
  { id: 'lyra', name: 'Lyra' },
  { id: 'setup', name: 'Setup' },
  { id: 'devices', name: 'Devices' },
] as const;
type Tab = (typeof TABS)[number]['id'];

interface Props {
  open: boolean;
  onClose: () => void;
  keys: Keys;
  spend: Spend;
  catalog: Catalog | null;
  reloadCatalog: () => Promise<void>;
  devicesRevision: number;
  pushKey: string;
  upcomingCalls: Call[];
  memories: Memory[];
  routines: Routines;
}

export function AdminSheet({
  open, onClose, keys, spend, catalog, reloadCatalog, devicesRevision, pushKey, upcomingCalls, memories, routines,
}: Props) {
  const toast = useToast();
  // Without a key there is only one thing worth doing here. Decided on opening,
  // so adding that key doesn't whisk you to another tab.
  const first: Tab = keys.mistral || keys.openrouter ? 'lyra' : 'setup';
  const [picked, setPicked] = useState<Tab | null>(null);
  const tab = picked ?? first;
  useEffect(() => setPicked(open ? first : null), [open]);
  const clear = () =>
    api('DELETE', '/api/messages').then(
      () => toast('Chat cleared'),
      (error) => toast(errorText(error)),
    );

  return (
    <Modal open={open} onClose={onClose} label="Admin" className="sheet">
      <header className="sheet-head">
        <button type="button" className="icon-button" aria-label="Back to chat" onClick={onClose}><Icon name="back" /></button>
        <h2>Admin</h2>
      </header>
      <div className="tabs segments" role="tablist" aria-label="Admin sections">
        {TABS.map(({ id, name }) => (
          <button type="button" key={id} role="tab" aria-selected={tab === id} onClick={() => setPicked(id)}>{name}</button>
        ))}
      </div>
      <div className="sheet-body" role="tabpanel">
        {tab === 'lyra' && (
          <>
            <section>
              <h3 className="section-title">Routines</h3>
              <RoutineRows routines={routines} />
            </section>
            <section>
              <h3 className="section-title">What Lyra remembers</h3>
              <Memories memories={memories} />
            </section>
            <section>
              <h3 className="section-title">Calls</h3>
              <Calls pushKey={pushKey} upcoming={upcomingCalls} />
              <p className="small muted note">Calls and voice notes use your Mistral key, or OpenRouter without one.</p>
            </section>
          </>
        )}
        {tab === 'setup' && (
          <>
            <section>
              <h3 className="section-title">API keys</h3>
              <ul className="panel">
                {PROVIDERS.map((p) => <KeyRow key={p.route} {...p} saved={keys[p.route]} />)}
              </ul>
              <p className="small muted note">Keys are encrypted on your server and are never sent back to a device.</p>
            </section>
            <section>
              <h3 className="section-title">Models</h3>
              <Models catalog={catalog} reload={reloadCatalog} />
            </section>
            <section>
              <h3 className="section-title">Spending</h3>
              <Spending spend={spend} />
              <p className="small muted note">An estimate. Your provider's dashboard has the real bill.</p>
            </section>
          </>
        )}
        {tab === 'devices' && (
          <>
            <section>
              <h3 className="section-title">Synced devices</h3>
              <Devices revision={devicesRevision} />
            </section>
            <Install />
            <Backup />
            <section>
              <h3 className="section-title">Chat history</h3>
              <ConfirmButton className="danger" confirm="Tap again to delete every message and photo" onConfirm={clear}>
                Clear chat
              </ConfirmButton>
              <p className="small muted note">Your list and what Lyra remembers stay.</p>
            </section>
          </>
        )}
        <p className="small muted center">Uncooked {VERSION_LABEL}</p>
      </div>
    </Modal>
  );
}
