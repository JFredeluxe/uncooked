// Calendar feeds: what is on today (shown on Today) and the settings for adding them (under You, then Lyra).
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { ConnectorInfo } from '../../../server/src/connectors.ts';
import type { CalendarSource, StoredEvent } from '../../../server/src/calendar.ts';
import { api, errorText } from '../api.ts';
import { ConfirmButton, Pane, useToast } from '../components/ui.tsx';
import { clock, dueLabel } from '../format.ts';
import { useNow } from '../hooks.ts';

interface Today {
  events: StoredEvent[];
  feeds: number;
}

function range(event: StoredEvent): string {
  if (event.allDay) return 'All day';
  return event.end ? `${clock(event.start)} to ${clock(event.end)}` : clock(event.start);
}

/** Today's events from the calendars you added. Nothing at all until you add one. */
export function TodayCalendar({ revision }: { revision: number }) {
  const [today, setToday] = useState<Today | null>(null);
  const now = useNow(60_000);
  useEffect(() => {
    api<Today>('GET', '/api/calendar').then(setToday, () => {});
  }, [revision]);
  if (!today || today.feeds === 0) return null;
  return (
    <section>
      <div className="section-head"><h2>On your calendar</h2></div>
      <Pane>
        {today.events.length === 0 ? (
          <p className="empty muted">Nothing on your calendar today.</p>
        ) : (
          <ul>
            {today.events.map((event) => {
              const over = !event.allDay && (event.end ?? event.start) < now;
              return (
                <li className={over ? 'row cal-event over' : 'row cal-event'} key={event.id}>
                  <span className="grow">
                    {event.title}
                    <span className="small muted block">
                      {range(event)}{event.location ? `, ${event.location}` : ''}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Pane>
    </section>
  );
}

function ago(at: number | null): string {
  return at ? `Read ${dueLabel(new Date(at).toISOString()).toLowerCase()}` : 'Not read yet';
}

/** Sends this device to Google's own sign-in page. On Android the app hands that page to the browser. */
async function goToGoogle(): Promise<void> {
  const { url } = await api<{ url: string }>('POST', '/api/connectors/google/start');
  window.location.assign(url);
}

function SourceRow({ source, onChanged }: { source: CalendarSource; onChanged: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const google = source.kind === 'google';
  const signedOut = google && /connect it again/i.test(source.lastError);
  const sync = async () => {
    setBusy(true);
    try {
      await api('POST', `/api/calendar/sources/${source.id}/sync`);
      toast('Calendar refreshed');
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const reconnect = () => goToGoogle().catch((error) => toast(errorText(error)));
  const remove = async () => {
    try {
      const done = await api<{ revoked?: boolean }>('DELETE', `/api/calendar/sources/${source.id}`);
      if (google) {
        toast(done.revoked === false
          ? "Removed here. Google couldn't be reached, so remove Uncooked at myaccount.google.com/permissions too."
          : 'Disconnected. Google no longer lets Uncooked in.');
      }
    } catch (error) {
      toast(errorText(error));
    }
    onChanged();
  };
  return (
    <li className="row">
      <span className="grow">
        {source.name}
        <span className="small muted block">
          {source.kind === 'file' ? 'From a file' : source.host}, {source.eventCount} {source.eventCount === 1 ? 'event' : 'events'}
        </span>
        {source.lastError
          ? <span className="small block cal-error" role="alert">{source.lastError} Showing what it had before.</span>
          : source.kind !== 'file' && <span className="small muted block">{ago(source.lastSync)}</span>}
        {(source.skipped > 0 || source.partial > 0) && (
          <span className="small muted block">
            {source.skipped > 0 && `${source.skipped} couldn't be read. `}
            {source.partial > 0 && `${source.partial} repeat${source.partial === 1 ? 's' : ''} in a way that only shows once.`}
          </span>
        )}
      </span>
      {signedOut ? (
        <button type="button" className="pill" onClick={() => void reconnect()} aria-label={`Connect ${source.name} again`}>Connect again</button>
      ) : source.kind !== 'file' && (
        <button type="button" className="pill" onClick={sync} disabled={busy} aria-label={`Refresh ${source.name}`}>
          {busy ? 'Reading…' : 'Refresh'}
        </button>
      )}
      <ConfirmButton
        className="pill quiet" label={`${google ? 'Disconnect' : 'Remove'} ${source.name}`}
        confirm={google ? 'Disconnect?' : 'Remove?'} onConfirm={() => void remove()}
      >
        {google ? 'Disconnect' : 'Remove'}
      </ConfirmButton>
    </li>
  );
}

export function Connections({ revision }: { revision: number }) {
  const toast = useToast();
  const [state, setState] = useState<{ connectors: ConnectorInfo[]; calendars: CalendarSource[] } | null>(null);
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  const [adding, setAdding] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const load = useCallback(() => api<NonNullable<typeof state>>('GET', '/api/connectors').then(setState, () => {}), []);
  useEffect(() => void load(), [load, revision]);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setAdding(true);
    try {
      await api('POST', '/api/calendar/sources', { name: name.trim(), url: link.trim() });
      setName('');
      setLink('');
      toast('Calendar added');
      await load();
    } catch (error) {
      toast(errorText(error));
    } finally {
      setAdding(false);
    }
  };

  const importFile = async (picked: File | undefined) => {
    if (!picked) return;
    try {
      const label = picked.name.replace(/\.[^.]+$/, '').slice(0, 60) || 'Calendar';
      const response = await fetch(`/api/calendar/import?name=${encodeURIComponent(label)}`, {
        method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: picked,
      });
      if (!response.ok) throw new Error(((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? "That file didn't work.");
      toast('Calendar imported');
      await load();
    } catch (error) {
      toast(errorText(error));
    } finally {
      if (file.current) file.current.value = '';
    }
  };

  const [signing, setSigning] = useState(false);
  const connectGoogle = async () => {
    setSigning(true);
    try {
      await goToGoogle();
    } catch (error) {
      toast(errorText(error));
      setSigning(false);
    }
  };

  const off = state?.connectors.filter((c) => c.status === 'off') ?? [];
  const googleReady = state?.connectors.find((c) => c.id === 'google' && c.status === 'ready');
  const hasGoogle = state?.calendars.some((source) => source.kind === 'google') ?? false;
  return (
    <>
      <Pane><ul>
        {state?.calendars.length === 0 && (
          <li className="row muted">
            {state.connectors.some((c) => c.id === 'google' && c.status === 'ready')
              ? "No calendars yet. Connect Google, or add the link from Outlook, Apple or your school's Canvas."
              : "No calendars yet. Add the link from Google Calendar, Outlook, Apple or your school's Canvas."}
          </li>
        )}
        {state?.calendars.map((source) => <SourceRow key={source.id} source={source} onChanged={() => void load()} />)}
        {googleReady && (
          <li className="row">
            <span className="grow">
              {hasGoogle ? 'Add another Google account' : 'Connect Google Calendar'}
              <span className="small muted block">{googleReady.about}</span>
            </span>
            <button type="button" className="pill" onClick={() => void connectGoogle()} disabled={signing}>
              {signing ? 'Opening Google…' : 'Connect'}
            </button>
          </li>
        )}
        <li className="row">
          <form className="memory-form cal-form" onSubmit={add}>
            <input
              value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Name, like School"
              aria-label="Calendar name"
            />
            <input
              value={link} onChange={(e) => setLink(e.target.value)} maxLength={2000} placeholder="Calendar link (.ics)"
              aria-label="Calendar link" type="url" inputMode="url" autoComplete="off" spellCheck={false}
            />
            <button className="pill" disabled={adding || name.trim().length === 0 || link.trim().length < 8}>{adding ? 'Reading…' : 'Add'}</button>
          </form>
        </li>
        <li className="row">
          <span className="grow">
            Or a file
            <span className="small muted block">An .ics file you downloaded. It does not refresh.</span>
          </span>
          <input ref={file} type="file" accept=".ics,text/calendar" hidden aria-label="Calendar file" onChange={(e) => void importFile(e.target.files?.[0])} />
          <button type="button" className="pill" onClick={() => file.current?.click()}>Choose file</button>
        </li>
        {off.map((c) => (
          <li className="row" key={c.id}>
            <span className="grow">
              {c.name}
              <span className="small muted block">{c.about}</span>
              {c.needs && <span className="small muted block">Needs: {c.needs}</span>}
            </span>
            <span className="small muted">Off</span>
          </li>
        ))}
      </ul></Pane>
      <p className="small muted note">
        Links and Google sign-ins are stored encrypted on your server and never sent back to a device. Events are read every few hours, and only the title, time and place reach Lyra.
      </p>
    </>
  );
}
