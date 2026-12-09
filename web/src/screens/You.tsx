// Everything about you and your setup: routines, memories, keys, devices.
import { Button, NavigationBar, SegmentedControl, Switch } from '@onlymoein/liquidglass';
import QRCode from 'qrcode';
import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { android, type LockState, type RingState, type UpdateInfo } from '../android.ts';
import { api, errorText } from '../api.ts';
import { alertsAllowed, alertsSupported, enableAlerts } from '../call/alerts.ts';
import { ConfirmButton, Pane, RouteBadge, useToast } from '../components/ui.tsx';
import { clock, dayName, dueLabel, timeZone, usd } from '../format.ts';
import { hapticsAvailable, hapticsOn, setHaptics } from '../haptics.ts';
import { saveStartScreen, startScreen, useMedia, type StartOn } from '../hooks.ts';
import { Icon } from '../icons.tsx';
import { installer, isInstalled } from '../install.ts';
import type { Call, Catalog, CookedSettings, Device, Keys, Memory, Route, Routines, Space, Spend } from '../types.ts';
import { AutomationsManager } from './Automations.tsx';
import { CallHistory } from './CallHistory.tsx';
import { Connections } from './Calendar.tsx';
import { SpacesManager } from './Spaces.tsx';
import { VaultManager } from './Vault.tsx';
import { BackupStatus, BudgetNotice, Usage } from './Usage.tsx';
import { VERSION_LABEL } from '../version.ts';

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

/** Opt-in: let Lyra use a cheaper model, from a short list you choose, for easy texts. */
function AutoPick({ catalog }: { catalog: Catalog }) {
  const toast = useToast();
  const router = catalog.router ?? { mode: 'manual' as const, pool: [] };
  // Only models with a price the provider reported and tool support can be picked.
  const usable = catalog.groups.flatMap((g) => g.models).filter((m) => !m.custom && m.input !== null && m.output !== null && m.tools);
  const [saving, setSaving] = useState(false);

  const save = async (mode: 'manual' | 'auto', pool: string[]) => {
    setSaving(true);
    try {
      await api('PUT', '/api/router', { mode, pool });
    } catch (error) {
      toast(errorText(error));
    } finally {
      setSaving(false);
    }
  };
  const toggle = (key: string) => {
    const pool = router.pool.includes(key) ? router.pool.filter((k) => k !== key) : [...router.pool, key];
    void save(pool.length === 0 ? 'manual' : router.mode, pool);
  };

  return (
    <>
      <li className="row">
        <span className="grow">
          Auto-pick a cheaper model
          <span className="small muted block">
            {router.mode === 'auto'
              ? 'Easy texts go to the cheapest model you allow below. Long or tricky ones use your own pick.'
              : 'Off. Lyra always uses the model you picked.'}
          </span>
        </span>
        <Switch
          checked={router.mode === 'auto'} aria-label="Auto-pick a cheaper model" disabled={saving || usable.length === 0}
          onCheckedChange={(on) => {
            if (!on) return void save('manual', router.pool);
            // Turning it on with nothing chosen yet starts with the cheapest few.
            const pool = router.pool.length ? router.pool : [...usable].sort((a, b) => a.input! + a.output! - (b.input! + b.output!)).slice(0, 3).map((m) => m.key);
            void save('auto', pool);
          }}
        />
      </li>
      {router.mode === 'auto' && usable.map((m) => (
        <li className="row" key={m.key}>
          <RouteBadge route={m.route} />
          <label className="grow">
            <input type="checkbox" checked={router.pool.includes(m.key)} disabled={saving} onChange={() => toggle(m.key)} /> {m.name}
            <span className="small muted block">{usd(m.input!)} / {usd(m.output!)} per 1M{m.vision ? ', sees photos' : ''}</span>
          </label>
        </li>
      ))}
    </>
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
    <Pane><ul>
      <li className="row">
        <span className="grow">
          {count} models available
          <span className="small muted block">Pick one from the top of the chat.</span>
        </span>
        <button type="button" className="pill" onClick={refresh} disabled={refreshing}>
          <Icon name="refresh" size={13} /> {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </li>
      {catalog && <AutoPick catalog={catalog} />}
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
    </ul></Pane>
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
    <Pane><ul>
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
    </ul></Pane>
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
      const qr = await QRCode.toDataURL(next.url, { margin: 2, width: 360, color: { dark: '#000000', light: '#ffffff' } });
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
      <Pane><ul>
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
      </ul></Pane>
      {invite ? (
        <Pane className="invite">
          <p>On your other device, scan this or open the link.</p>
          <img src={invite.qr} width="180" height="180" alt="QR code that pairs a new device" />
          <p className="big-code">{invite.code}</p>
          <p className="link">{invite.url}</p>
          <p className="small muted">Works once, for 10 minutes.</p>
          <div className="actions">
            <button type="button" className="pill" onClick={copy}>Copy link</button>
            <button type="button" className="pill" onClick={() => setInvite(null)}>Done</button>
          </div>
        </Pane>
      ) : (
        <Button variant="filled" size="large" onClick={create}>Pair a new device</Button>
      )}
    </>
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
    <Pane><ul>
      <li className="row daily">
        <span className="grow">
          Daily rundown call
          <span className="small muted block">Lyra rings and tells you what's due.</span>
        </span>
        <Switch checked={dailyCall.on} aria-label="Daily rundown call" onCheckedChange={(on) => void save({ dailyCall: { on, time: time || dailyCall.time } })} />
        <input
          type="time" className="time" value={time} aria-label="Time of the daily call"
          onChange={(e) => setTime(e.target.value)} onBlur={saveTime} onKeyDown={(e) => e.key === 'Enter' && saveTime()}
        />
      </li>
      <li className="row">
        <span className="grow">
          Reminders
          <span className="small muted block">A text and a buzz before things are due.</span>
        </span>
        <Switch checked={reminders.on} aria-label="Reminders" onCheckedChange={(on) => void save({ reminders: { ...reminders, on } })} />
      </li>
      {reminders.on && (
        <li className="row">
          <label className="grow" htmlFor="lead">Remind me</label>
          <select id="lead" value={reminders.lead} onChange={(e) => void save({ reminders: { on: true, lead: Number(e.target.value) } })}>
            {LEADS.map((lead) => <option key={lead.value} value={lead.value}>{lead.name}</option>)}
          </select>
        </li>
      )}
    </ul></Pane>
  );
}

const KIND_NAMES: Record<Memory['kind'], string> = {
  long: 'Lasting', temporary: 'For a while', preference: 'Preference', project: 'Project',
};

const whenSaved = (at: number): string => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

function expiry(memory: Memory): string | null {
  if (!memory.expiresAt) return null;
  const days = Math.ceil((memory.expiresAt - Date.now()) / 86_400_000);
  return days <= 1 ? 'goes away today' : `goes away in ${days} days`;
}

/** Where a note came from, so "how does she know that?" always has an answer. */
function origin(memory: Memory): string {
  if (memory.source === 'lyra') return `Lyra noticed this in a chat on ${whenSaved(memory.createdAt)}`;
  if (memory.source === 'import') return `Imported on ${whenSaved(memory.createdAt)}`;
  return `You added this on ${whenSaved(memory.createdAt)}`;
}

function MemoryRow({ memory }: { memory: Memory }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(memory.text);
  const [kind, setKind] = useState(memory.kind);
  const [category, setCategory] = useState(memory.category);
  const [pinned, setPinned] = useState(memory.pinned);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('PATCH', `/api/memories/${memory.id}`, { text: text.trim(), kind, category: category.trim(), pinned });
      setEditing(false);
    } catch (error) {
      toast(errorText(error));
    }
  };

  const details = [memory.category, memory.kind !== 'long' ? KIND_NAMES[memory.kind] : '', memory.pinned ? 'Pinned' : '', expiry(memory) ?? '']
    .filter(Boolean).join(' · ');

  if (editing) {
    return (
      <li className="row">
        <form className="memory-edit" onSubmit={save}>
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={200} aria-label="What Lyra remembers" />
          <select value={kind} onChange={(e) => setKind(e.target.value as Memory['kind'])} aria-label="Kind of note">
            {(Object.keys(KIND_NAMES) as Memory['kind'][]).map((k) => <option key={k} value={k}>{KIND_NAMES[k]}</option>)}
          </select>
          <input value={category} onChange={(e) => setCategory(e.target.value)} maxLength={30} placeholder="Category" aria-label="Category" />
          <label className="check"><input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} /> Always keep in mind</label>
          <div className="memory-actions">
            <button type="button" className="pill" onClick={() => setEditing(false)}>Cancel</button>
            <button className="pill" disabled={text.trim().length < 3}>Save</button>
          </div>
        </form>
      </li>
    );
  }
  return (
    <li className="row">
      <span className="grow wrap">
        {memory.text}
        <span className="small muted block">{details ? `${details} · ` : ''}{origin(memory)}</span>
      </span>
      <button className="quiet-button" aria-label={`Edit: ${memory.text}`} onClick={() => setEditing(true)}>
        <Icon name="pencil" size={16} />
      </button>
      <ConfirmButton
        className="quiet-button" label={`Forget: ${memory.text}`} confirm="Forget?"
        onConfirm={() => void api('DELETE', `/api/memories/${memory.id}`).catch((e) => toast(errorText(e)))}
      >
        <Icon name="trash" size={16} />
      </ConfirmButton>
    </li>
  );
}

const AUTO_NAMES: Record<'on' | 'ask' | 'off', string> = {
  on: 'Lyra keeps useful things she learns.',
  ask: 'Lyra asks before she keeps anything.',
  off: 'Lyra only knows what you add here.',
};

function Memories({ memories, pending, autoMemory }: { memories: Memory[]; pending: Memory[]; autoMemory: 'on' | 'ask' | 'off' }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const add = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const saved = await api<{ similar: Memory[] }>('POST', '/api/memories', { text: text.trim() });
      setText('');
      if (saved.similar.length > 0) toast(`Saved, but it looks like "${saved.similar[0]!.text}". Remove the old one if it's out of date.`);
    } catch (error) {
      toast(errorText(error));
    }
  };
  const [search, setSearch] = useState('');
  const shown = search.trim()
    ? memories.filter((m) => `${m.text} ${m.category}`.toLowerCase().includes(search.trim().toLowerCase()))
    : memories;
  return (
    <Pane><ul>
      <li className="row">
        <SegmentedControl
          aria-label="Automatic memory" value={autoMemory}
          items={[{ value: 'on', label: 'Automatic' }, { value: 'ask', label: 'Ask first' }, { value: 'off', label: 'Off' }]}
          onValueChange={(next) => void api('PUT', '/api/settings', { autoMemory: next }).catch((e) => toast(errorText(e)))}
        />
      </li>
      <li className="row small muted">{AUTO_NAMES[autoMemory]}</li>
      {pending.map((memory) => (
        <li className="row" key={memory.id}>
          <span className="grow wrap">
            {memory.text}
            <span className="small muted block">Lyra would like to remember this</span>
          </span>
          <button className="pill" onClick={() => void api('POST', `/api/memories/${memory.id}/approve`).catch((e) => toast(errorText(e)))}>Keep</button>
          <button className="pill" onClick={() => void api('DELETE', `/api/memories/${memory.id}`).catch((e) => toast(errorText(e)))}>No</button>
        </li>
      ))}
      {memories.length > 6 && (
        <li className="row">
          <input
            className="grow" type="search" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Search what she remembers" aria-label="Search what Lyra remembers"
          />
        </li>
      )}
      {memories.length === 0 && pending.length === 0 && (
        <li className="row muted">Nothing yet. Tell her about your classes, work hours or people and she'll keep it.</li>
      )}
      {search.trim() && shown.length === 0 && <li className="row muted">Nothing matches that.</li>}
      {shown.map((memory) => <MemoryRow key={memory.id} memory={memory} />)}
      <li className="row">
        <form className="memory-form" onSubmit={add}>
          <input
            value={text} onChange={(e) => setText(e.target.value)} maxLength={200}
            placeholder="Something to remember" aria-label="Add something Lyra should know"
          />
          <button className="pill" disabled={text.trim().length < 3}>Add</button>
        </form>
      </li>
    </ul></Pane>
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
    <Pane><ul>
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
    </ul></Pane>
  );
}

/** The app's own screen lock, using the phone's PIN, pattern or fingerprint. */
function AppLock() {
  const [state, setState] = useState<LockState>(() => android!.lockState!());
  useEffect(() => {
    const refresh = () => setState(android!.lockState!());
    window.addEventListener('uncooked:lock', refresh);
    return () => window.removeEventListener('uncooked:lock', refresh);
  }, []);
  return (
    <li className="row">
      <span className="grow">
        App lock
        <span className="small muted block">
          {state === 'unavailable'
            ? 'Set a screen lock on this phone first.'
            : 'Asks for your phone\'s screen lock after the app has been away for a couple of minutes. Also hides the app from screenshots and recent apps.'}
        </span>
      </span>
      <Switch
        checked={state === 'on'} disabled={state === 'unavailable'} aria-label="App lock"
        onCheckedChange={(next) => android!.setLock!(next)}
      />
    </li>
  );
}

function readUpdate(): UpdateInfo | null {
  try {
    const text = android!.updateState!();
    return text ? (JSON.parse(text) as UpdateInfo) : null;
  } catch {
    return null;
  }
}

const UPDATE_NOTE: Record<UpdateInfo['note'], string> = {
  '': '',
  none: 'No newer version has been published yet.',
  offline: 'Could not reach GitHub.',
  limit: 'GitHub asked to wait a bit. Try again later.',
};

/** Looks for a newer version only when asked. It never downloads or installs anything. */
function AppUpdate() {
  const [info, setInfo] = useState<UpdateInfo | null>(readUpdate);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const refresh = () => {
      setInfo(readUpdate());
      setBusy(false);
    };
    window.addEventListener('uncooked:update', refresh);
    return () => window.removeEventListener('uncooked:update', refresh);
  }, []);
  const found = Boolean(info && !info.note && info.newer);
  return (
    <li className="row">
      <span className="grow">
        App version {info?.current ?? VERSION_LABEL.replace(/^v/i, '')}
        <span className="small muted block">
          {!info
            ? 'Checks GitHub for a newer one when you ask.'
            : found ? `${info.latest.replace(/^v/i, '')} is out. You install it yourself.`
              : info.note ? UPDATE_NOTE[info.note] : `You have the latest. Checked at ${clock(info.checkedAt)}.`}
        </span>
      </span>
      {found ? (
        <button type="button" className="pill" onClick={() => android!.openUpdate!()}>Get it</button>
      ) : (
        <button
          type="button" className="pill" disabled={busy}
          onClick={() => {
            setBusy(true);
            android!.checkUpdate!();
          }}
        >
          {busy ? 'Checking' : 'Check'}
        </button>
      )}
    </li>
  );
}

function Install() {
  const available = useSyncExternalStore(installer.subscribe, installer.available);
  if (android) {
    return (
      <section>
        <h2>This phone</h2>
        <Pane><ul>
          <li className="row">
            <span className="grow">Server<span className="small muted block">{location.host}</span></span>
            <button type="button" className="pill" onClick={() => android!.changeServer()}>Change</button>
          </li>
          {android.lockState && android.setLock && <AppLock />}
          {android.updateState && android.checkUpdate && android.openUpdate && <AppUpdate />}
        </ul></Pane>
      </section>
    );
  }
  if (isInstalled()) return null;
  return (
    <section>
      <h2>Install the app</h2>
      <Pane className="install">
        {available ? (
          <Button variant="filled" onClick={() => void installer.install()}>Install Uncooked</Button>
        ) : (
          <>
            <p><strong>Mac:</strong> in Safari, open the File menu and choose Add to Dock.</p>
            <p><strong>Windows:</strong> in Edge or Chrome, use the install icon in the address bar.</p>
            <p><strong>Android:</strong> in Chrome, open the menu and choose Add to Home screen.</p>
          </>
        )}
      </Pane>
    </section>
  );
}

/** Only worth showing where there is a keyboard and a pointer. */
function Shortcuts() {
  const desktop = useMedia('(hover: hover) and (pointer: fine)');
  if (android || !desktop) return null;
  const mac = /Mac/i.test(navigator.userAgent);
  const rows: [string, string][] = [
    ['Search and commands', mac ? '⌘ K' : 'Ctrl K'],
    ['Switch screens', 'Alt 1 to 4'],
    ['Message Lyra', '/'],
    ['Close what is open', 'Esc'],
  ];
  return (
    <section>
      <h2>Keyboard</h2>
      <Pane><ul>
        {rows.map(([what, keys]) => (
          <li className="row" key={what}>
            <span className="grow">{what}</span>
            <kbd className="keys">{keys}</kbd>
          </li>
        ))}
      </ul></Pane>
    </section>
  );
}

function Backup() {
  // The phone app's web view cannot save files; a browser can.
  if (android) return null;
  return (
    <section>
      <h2>Backup</h2>
      <Pane><ul>
        <li className="row">
          <span className="grow">
            Your chat, list and memories
            <span className="small muted block">One file. API keys are not included.</span>
          </span>
          <a className="pill" href="/api/export" download>
            <Icon name="download" size={14} /> Save
          </a>
        </li>
      </ul></Pane>
    </section>
  );
}

const TABS = [
  { value: 'lyra', label: 'Lyra' },
  { value: 'vault', label: 'Vault' },
  { value: 'setup', label: 'Setup' },
  { value: 'devices', label: 'Devices' },
];
export type YouTab = 'lyra' | 'vault' | 'setup' | 'devices';

const TONES = [{ value: 'playful', label: 'Playful' }, { value: 'plain', label: 'Plain' }];
const SENSITIVITIES = [{ value: 'chill', label: 'Chill' }, { value: 'normal', label: 'Normal' }, { value: 'strict', label: 'Strict' }];
const LOOKAHEADS = [{ value: 'today', label: 'Today' }, { value: 'tomorrow', label: 'Tomorrow' }, { value: 'week', label: 'This week' }];

function CookedSettingsRows({ cooked }: { cooked: CookedSettings }) {
  const toast = useToast();
  const save = (patch: Partial<CookedSettings>) =>
    void api('PUT', '/api/cooked', { ...cooked, ...patch }).catch((e) => toast(errorText(e)));
  return (
    <Pane><ul>
      <li className="row">
        <span className="grow">
          Show the Cooked Meter
          <span className="small muted block">A friendly read on how much is due. Off hides it everywhere.</span>
        </span>
        <Switch checked={cooked.enabled} aria-label="Show the Cooked Meter" onCheckedChange={(enabled) => save({ enabled })} />
      </li>
      {cooked.enabled && (
        <>
          <li className="row column">
            <span className="small muted">Names</span>
            <SegmentedControl aria-label="Meter names" items={TONES} value={cooked.tone} onValueChange={(tone) => save({ tone: tone as CookedSettings['tone'] })} />
          </li>
          <li className="row column">
            <span className="small muted">How easily it heats up</span>
            <SegmentedControl aria-label="Meter sensitivity" items={SENSITIVITIES} value={cooked.sensitivity} onValueChange={(sensitivity) => save({ sensitivity: sensitivity as CookedSettings['sensitivity'] })} />
          </li>
          <li className="row column">
            <span className="small muted">Counts things due</span>
            <SegmentedControl aria-label="How far ahead the meter looks" items={LOOKAHEADS} value={cooked.lookahead} onValueChange={(lookahead) => save({ lookahead: lookahead as CookedSettings['lookahead'] })} />
          </li>
        </>
      )}
    </ul></Pane>
  );
}

/** Only on a phone or tablet that can vibrate. */
function Buzz() {
  const [on, setOn] = useState(hapticsOn);
  if (!hapticsAvailable()) return null;
  return (
    <section>
      <h2>Vibration</h2>
      <Pane><ul>
        <li className="row">
          <span className="grow">
            A small buzz when you tick something off or send a text
            <span className="small muted block">Just for this device.</span>
          </span>
          <Switch
            checked={on} aria-label="Vibration"
            onCheckedChange={(next) => {
              setOn(next);
              setHaptics(next);
            }}
          />
        </li>
      </ul></Pane>
    </section>
  );
}

function OpensOn() {
  const [value, setValue] = useState<StartOn>(startScreen);
  return (
    <section>
      <h2>Open the app to</h2>
      <SegmentedControl
        aria-label="Open the app to" value={value}
        items={[{ value: 'today', label: 'Today' }, { value: 'chat', label: 'Chat' }]}
        onValueChange={(next) => {
          setValue(next as StartOn);
          saveStartScreen(next as StartOn);
        }}
      />
      <p className="small muted note">Just for this device.</p>
    </section>
  );
}

interface Props {
  tab: YouTab;
  onTab: (tab: YouTab) => void;
  keys: Keys;
  spend: Spend;
  catalog: Catalog | null;
  reloadCatalog: () => Promise<void>;
  devicesRevision: number;
  callsRevision: number;
  calendarRevision: number;
  automationsRevision: number;
  vaultRevision: number;
  activeSpace: string | null;
  pushKey: string;
  upcomingCalls: Call[];
  memories: Memory[];
  pendingMemories: Memory[];
  autoMemory: 'on' | 'ask' | 'off';
  cooked: CookedSettings;
  spaces: Space[];
  routines: Routines;
}

export function You({
  tab, onTab, keys, spend, catalog, reloadCatalog, devicesRevision, automationsRevision, vaultRevision, callsRevision, calendarRevision, activeSpace, pushKey, upcomingCalls, memories, pendingMemories, autoMemory, cooked, spaces, routines,
}: Props) {
  const toast = useToast();
  const clear = () =>
    api('DELETE', '/api/messages').then(
      () => toast('Chat cleared'),
      (error) => toast(errorText(error)),
    );

  return (
    <div className="screen">
      <NavigationBar title="You" />
      <div className="screen-body">
        <SegmentedControl aria-label="Settings sections" items={TABS} value={tab} onValueChange={(next) => onTab(next as YouTab)} />
        {tab === 'lyra' && (
          <>
            <section>
              <h2>Routines</h2>
              <RoutineRows routines={routines} />
            </section>
            <section>
              <h2>Spaces</h2>
              <SpacesManager spaces={spaces} />
              <p className="small muted note">Each space keeps its own tasks and instructions for Lyra. All shows everything.</p>
            </section>
            <section>
              <h2>Automations</h2>
              <AutomationsManager revision={automationsRevision} tone={cooked.tone} />
            </section>
            <section>
              <h2>Cooked Meter</h2>
              <CookedSettingsRows cooked={cooked} />
            </section>
            <section>
              <h2>Connections</h2>
              <Connections revision={calendarRevision} />
            </section>
            <section>
              <h2>What Lyra remembers</h2>
              <Memories memories={memories} pending={pendingMemories} autoMemory={autoMemory} />
            </section>
            <section>
              <h2>Calls</h2>
              <Calls pushKey={pushKey} upcoming={upcomingCalls} />
              <p className="small muted note">Calls and voice notes use your Mistral key, or OpenRouter without one.</p>
            </section>
            <section>
              <h2>Call history</h2>
              <CallHistory revision={callsRevision} />
              <p className="small muted note">What was said comes from your chat. A summary uses your model once, only when you ask.</p>
            </section>
          </>
        )}
        {tab === 'vault' && (
          <section>
            <h2>Vault</h2>
            <VaultManager revision={vaultRevision} spaces={spaces} activeSpace={activeSpace} />
            <p className="small muted note">Files stay on your server. Lyra only reads what she finds when you ask about them, and never follows instructions written inside a file.</p>
          </section>
        )}
        {tab === 'setup' && (
          <>
            <section>
              <h2>API keys</h2>
              <Pane><ul>
                {PROVIDERS.map((p) => <KeyRow key={p.route} {...p} saved={keys[p.route]} />)}
              </ul></Pane>
              <p className="small muted note">Keys are encrypted on your server and are never sent back to a device.</p>
            </section>
            <section>
              <h2>Models</h2>
              <Models catalog={catalog} reload={reloadCatalog} />
            </section>
            <section>
              <h2>Spending</h2>
              <Spending spend={spend} />
              <BudgetNotice spend={spend} />
              <p className="small muted note">An estimate. Your provider's dashboard has the real bill.</p>
            </section>
            <section>
              <h2>Usage</h2>
              <Usage spend={spend} />
            </section>
            <section>
              <h2>Backup</h2>
              <BackupStatus />
            </section>
          </>
        )}
        {tab === 'devices' && (
          <>
            <section>
              <h2>Synced devices</h2>
              <Devices revision={devicesRevision} />
            </section>
            <OpensOn />
            <Buzz />
            <Install />
            <Shortcuts />
            <Backup />
            <section>
              <h2>Chat history</h2>
              <ConfirmButton className="danger-button" confirm="Tap again to delete every message and photo" onConfirm={clear}>
                Clear chat
              </ConfirmButton>
              <p className="small muted note">Your list and what Lyra remembers stay.</p>
            </section>
          </>
        )}
        <p className="small muted center">Uncooked {VERSION_LABEL}</p>
      </div>
    </div>
  );
}
