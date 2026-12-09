// Google Calendar, read only. The owner signs in once with their own Google Cloud client; this keeps the
// refresh token sealed (like an API key) and reads events from the primary calendar into the same place
// calendar feeds go. Nothing is ever written to Google, and no other Google service is touched.
import { createHash, randomBytes } from 'node:crypto';
import type { Config } from './config.ts';
import { CalendarError, type Calendar, type CalendarSource } from './calendar.ts';
import type { CalEvent } from './ics.ts';
import { instantOf } from './time.ts';

export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
export const CALLBACK_PATH = '/api/connectors/google/callback';

const SIGN_IN_MS = 10 * 60_000;
const MAX_PENDING = 10;
const MAX_PAGES = 10;
const MAX_EVENTS = 2000;
const DAY = 86_400_000;
const BEHIND_MS = DAY;
const AHEAD_MS = 90 * DAY;

/**
 * Something to tell the owner. `reauth` means the sign-in itself is no good any more. `stale` means Google refused
 * the short-lived access token, so one more try with a new one is worth it. The status is ours to answer with,
 * never Google's: a 401 from here would look to the app like a device that was unpaired.
 */
export class GoogleError extends CalendarError {
  constructor(message: string, status = 502, readonly reauth = false, readonly stale = false) {
    super(message, status);
  }
}

interface Pending {
  verifier: string;
  expires: number;
}

interface GoogleEvent {
  id?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  attendees?: { self?: boolean; responseStatus?: string }[];
}

export interface GoogleDeps {
  config: Config;
  calendar: Calendar;
  timeZone: () => string;
  /** Replaced in tests. */
  fetch?: typeof fetch;
  now?: () => number;
}

const b64 = (bytes: Buffer): string => bytes.toString('base64url');

/** What the owner needs to do before this can work, or null when it can. */
export function googleProblem(config: Config): string | null {
  if (!config.googleClientId || !config.googleClientSecret) {
    return 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on your server, from your own Google Cloud project. Steps are in docs/GOOGLE.md.';
  }
  if (!config.publicUrl) return 'Set PUBLIC_URL to the https address you open Uncooked at, so Google knows where to send you back.';
  return null;
}

export class GoogleCalendar {
  private readonly pending = new Map<string, Pending>();
  private readonly tokens = new Map<string, { value: string; until: number }>();
  private readonly doFetch: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly deps: GoogleDeps) {
    this.doFetch = deps.fetch ?? fetch;
    this.now = deps.now ?? Date.now;
  }

  private get urls() {
    const base = this.deps.config.googleBaseUrl;
    return base
      ? { auth: `${base}/o/oauth2/v2/auth`, token: `${base}/token`, revoke: `${base}/revoke`, api: `${base}/calendar/v3` }
      : {
          auth: 'https://accounts.google.com/o/oauth2/v2/auth',
          token: 'https://oauth2.googleapis.com/token',
          revoke: 'https://oauth2.googleapis.com/revoke',
          api: 'https://www.googleapis.com/calendar/v3',
        };
  }

  ready(): boolean {
    return googleProblem(this.deps.config) === null;
  }

  redirectUri(): string {
    return `${this.deps.config.publicUrl ?? ''}${CALLBACK_PATH}`;
  }

  /** The address to send the owner to. Remembers a one-time code for coming back. */
  start(): { url: string } {
    const problem = googleProblem(this.deps.config);
    if (problem) throw new GoogleError(problem, 409);
    const now = this.now();
    for (const [key, entry] of this.pending) if (entry.expires <= now) this.pending.delete(key);
    while (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);

    const state = b64(randomBytes(24));
    const verifier = b64(randomBytes(32));
    this.pending.set(state, { verifier, expires: now + SIGN_IN_MS });
    const query = new URLSearchParams({
      client_id: this.deps.config.googleClientId!,
      redirect_uri: this.redirectUri(),
      response_type: 'code',
      scope: GOOGLE_SCOPE,
      access_type: 'offline',
      // Asks again every time, so Google always hands back a refresh token.
      prompt: 'consent',
      state,
      code_challenge: b64(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
    });
    return { url: `${this.urls.auth}?${query}` };
  }

  /** Google sent the owner back with a code. Swaps it for a sign-in, adds the calendar and reads it. */
  async finish(code: string, state: string): Promise<CalendarSource> {
    const entry = this.pending.get(state);
    this.pending.delete(state); // one try only
    if (!entry || entry.expires <= this.now()) throw new GoogleError('That sign-in link ran out. Start again from Uncooked.', 400);

    const granted = await this.token({
      grant_type: 'authorization_code', code, redirect_uri: this.redirectUri(), code_verifier: entry.verifier,
    });
    const refresh = granted.refresh_token;
    if (typeof refresh !== 'string' || refresh.length === 0) {
      throw new GoogleError('Google did not hand over a lasting sign-in. Start again and allow access when it asks.', 502);
    }
    try {
      if (!String(granted.scope ?? '').split(' ').includes(GOOGLE_SCOPE)) {
        throw new GoogleError('Calendar access was not allowed, so nothing was connected.', 400);
      }
      const me = await this.get<{ id?: string; summary?: string }>(String(granted.access_token), '/calendars/primary');
      const account = String(me.id ?? '').slice(0, 120);
      if (!account) throw new GoogleError("Google didn't say whose calendar this is.", 502);
      const known = this.deps.calendar.byHost('google', account);
      let source: CalendarSource;
      if (known) {
        const older = this.deps.calendar.link(known.id);
        this.deps.calendar.reseal(known.id, refresh);
        if (older && older !== refresh) await this.revoke(older); // the sign-in it replaces
        source = known;
      } else {
        source = this.deps.calendar.add({ name: 'Google Calendar', kind: 'google', secret: refresh, host: account });
      }
      this.tokens.set(source.id, { value: String(granted.access_token), until: this.now() + Math.max(0, Number(granted.expires_in ?? 0) - 60) * 1000 });
      return source;
    } catch (error) {
      await this.revoke(refresh); // do not leave a sign-in nobody can see or remove
      throw error;
    }
  }

  /** Reads the next stretch of the primary calendar. */
  async pull(id: string): Promise<{ events: CalEvent[]; skipped: number }> {
    const now = this.now();
    const zone = this.deps.timeZone();
    const events: CalEvent[] = [];
    let skipped = 0;
    let page: string | undefined;
    for (let i = 0; i < MAX_PAGES && events.length < MAX_EVENTS; i++) {
      const query = new URLSearchParams({
        singleEvents: 'true', orderBy: 'startTime', maxResults: '250', showDeleted: 'false',
        timeMin: new Date(now - BEHIND_MS).toISOString(), timeMax: new Date(now + AHEAD_MS).toISOString(),
        fields: 'nextPageToken,items(id,status,summary,description,location,start,end,attendees(self,responseStatus))',
      });
      if (page) query.set('pageToken', page);
      const result = await this.read<{ items?: GoogleEvent[]; nextPageToken?: string }>(id, `/calendars/primary/events?${query}`);
      for (const item of result.items ?? []) {
        const made = toEvent(item, zone);
        if (made === 'skip') continue;
        if (made === 'unreadable') skipped++;
        else if (events.length < MAX_EVENTS) events.push(made);
      }
      page = result.nextPageToken;
      if (!page) break;
    }
    return { events, skipped };
  }

  /** Cancels Uncooked's access at Google, then forgets the calendar. Says whether Google confirmed. */
  async disconnect(id: string): Promise<{ revoked: boolean }> {
    const refresh = this.deps.calendar.link(id);
    const revoked = refresh ? await this.revoke(refresh) : false;
    this.tokens.delete(id);
    if (!this.deps.calendar.remove(id)) throw new GoogleError('No such calendar.', 404);
    return { revoked };
  }

  forget(id: string): void {
    this.tokens.delete(id);
  }

  // --- talking to Google ---

  private async post(url: string, form: Record<string, string>): Promise<{ status: number; json: Record<string, unknown> }> {
    let response: Response;
    try {
      response = await this.doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new GoogleError("Couldn't reach Google. Try again in a minute.", 502);
    }
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: response.status, json };
  }

  private async token(form: Record<string, string>): Promise<Record<string, unknown>> {
    const { status, json } = await this.post(this.urls.token, {
      ...form, client_id: this.deps.config.googleClientId!, client_secret: this.deps.config.googleClientSecret!,
    });
    if (status === 200 && typeof json.access_token === 'string') return json;
    // Only Google's short error code is looked at; nothing from the reply is passed along.
    if (json.error === 'invalid_grant') {
      throw new GoogleError(
        form.grant_type === 'refresh_token' ? 'Google ended this sign-in. Connect it again.' : 'That sign-in was not accepted. Start again from Uncooked.',
        form.grant_type === 'refresh_token' ? 409 : 400, form.grant_type === 'refresh_token',
      );
    }
    if (json.error === 'invalid_client' || json.error === 'redirect_uri_mismatch') {
      throw new GoogleError("Google didn't accept this server's client ID or secret. Check them against your Google Cloud project.", 502);
    }
    throw new GoogleError("Google wouldn't sign in. Try again in a minute.", 502);
  }

  private async accessToken(id: string, fresh = false): Promise<string> {
    const cached = this.tokens.get(id);
    if (!fresh && cached && cached.until > this.now()) return cached.value;
    const refresh = this.deps.calendar.link(id);
    if (!refresh) throw new GoogleError("The saved Google sign-in can't be opened. Connect it again.", 409, true);
    const granted = await this.token({ grant_type: 'refresh_token', refresh_token: refresh });
    const value = String(granted.access_token);
    this.tokens.set(id, { value, until: this.now() + Math.max(0, Number(granted.expires_in ?? 0) - 60) * 1000 });
    return value;
  }

  /** One read of the API as a saved calendar. Tries once more with a new token if Google says the old one is stale. */
  private async read<T>(id: string, path: string): Promise<T> {
    for (const fresh of [false, true]) {
      try {
        return await this.get<T>(await this.accessToken(id, fresh), path);
      } catch (error) {
        if (!(error instanceof GoogleError) || !error.stale || fresh) throw error;
        this.tokens.delete(id);
      }
    }
    throw new GoogleError("Couldn't read Google Calendar.", 502);
  }

  private async get<T>(accessToken: string, path: string): Promise<T> {
    let response: Response;
    try {
      response = await this.doFetch(`${this.urls.api}${path}`, {
        headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new GoogleError("Couldn't reach Google Calendar. Try again in a minute.", 502);
    }
    if (response.status === 401) throw new GoogleError('Google turned the request down. Connect it again.', 409, true, true);
    if (response.status === 403) throw new GoogleError('Google says this account has not allowed calendar access, or the Calendar API is switched off in your Google Cloud project.', 403);
    if (response.status === 429 || response.status >= 500) throw new GoogleError('Google is busy. It will try again later.', 502);
    if (!response.ok) throw new GoogleError("Google Calendar didn't answer properly.", 502);
    return (await response.json().catch(() => ({}))) as T;
  }

  private async revoke(refresh: string): Promise<boolean> {
    try {
      const { status } = await this.post(this.urls.revoke, { token: refresh });
      return status === 200;
    } catch {
      return false;
    }
  }
}

const stripTags = (text: string): string => text.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/** One Google event as a calendar event, or what to do with it instead. */
function toEvent(item: GoogleEvent, zone: string): CalEvent | 'skip' | 'unreadable' {
  if (item.status === 'cancelled') return 'skip';
  // An event the owner turned down is not on their calendar.
  if (item.attendees?.some((who) => who.self && who.responseStatus === 'declined')) return 'skip';
  const at = (when: GoogleEvent['start']): { at: number; allDay: boolean } | null => {
    if (when?.dateTime) {
      const ms = Date.parse(when.dateTime);
      return Number.isFinite(ms) ? { at: ms, allDay: false } : null;
    }
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(when?.date ?? '');
    if (!day) return null;
    return { at: instantOf({ year: Number(day[1]), month: Number(day[2]), day: Number(day[3]), hour: 0, minute: 0 }, zone), allDay: true };
  };
  const start = at(item.start);
  if (!start) return 'unreadable';
  const end = item.end ? at(item.end) : null;
  if (end && end.at < start.at) return 'unreadable';
  return {
    uid: String(item.id ?? '').slice(0, 200),
    title: (item.summary ?? '').trim().slice(0, 200) || '(no title)',
    start: start.at,
    end: end ? end.at : start.allDay ? start.at + DAY : null,
    allDay: start.allDay,
    location: (item.location ?? '').slice(0, 200),
    notes: stripTags(item.description ?? '').slice(0, 600),
  };
}
