// Keeps calendar feeds up to date. A feed is read when it is added, then every few
// hours, and on request. A feed that fails keeps the events it already had and says why.
import { CalendarError, type CalendarSource } from './calendar.ts';
import { parseIcs } from './ics.ts';
import { checkFeedUrl, FetchRefused } from './safe-fetch.ts';
import type { Store } from './store.ts';
import type { CalEvent } from './ics.ts';

export type FeedFetcher = (url: string) => Promise<string>;

/** Reads a Google calendar that was connected with a sign-in rather than a link. */
export interface GoogleReader {
  pull(id: string): Promise<{ events: CalEvent[]; skipped: number }>;
}

export const SYNC_EVERY_MS = 3 * 3_600_000;
const DAY_MS = 86_400_000;
const BEHIND_MS = DAY_MS;
const AHEAD_MS = 90 * DAY_MS;

const looksLikeCalendar = (text: string): boolean => /BEGIN:VCALENDAR/i.test(text);

export class CalendarSync {
  private timer: NodeJS.Timeout | null = null;
  private soon: NodeJS.Timeout | null = null;
  private stopped = false;
  private readonly running = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly fetchFeed: FeedFetcher,
    private readonly changed: () => void,
    private readonly google: GoogleReader | null = null,
  ) {}

  start(everyMs = SYNC_EVERY_MS): void {
    this.timer = setInterval(() => void this.syncAll().catch(() => {}), everyMs);
    this.timer.unref();
    // Feeds that went stale while the server was off catch up shortly after it starts.
    this.soon = setTimeout(() => void this.syncAll(everyMs).catch(() => {}), 20_000);
    this.soon.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.soon) clearTimeout(this.soon);
  }

  /** Adds a calendar from a link. Nothing is kept unless the link really gave a calendar. */
  async addLink(name: string, link: string): Promise<CalendarSource> {
    const url = this.check(link);
    const text = await this.download(url.toString());
    const source = this.store.calendar.add({ name, kind: 'url', url: url.toString(), host: url.hostname });
    this.ingest(source.id, text);
    this.changed();
    return this.store.calendar.source(source.id)!;
  }

  /** Adds a calendar from a file the owner uploaded. It does not refresh. */
  importFile(name: string, text: string): CalendarSource {
    if (!looksLikeCalendar(text)) throw new CalendarError("That doesn't look like a calendar (.ics) file.");
    const source = this.store.calendar.add({ name, kind: 'file' });
    this.ingest(source.id, text);
    this.changed();
    return this.store.calendar.source(source.id)!;
  }

  async sync(id: string): Promise<CalendarSource> {
    const source = this.store.calendar.source(id);
    if (!source) throw new CalendarError('No such calendar.', 404);
    if (source.kind === 'file') throw new CalendarError("A file can't be refreshed. Import it again to update it.", 409);
    if (this.running.has(id)) return source;
    this.running.add(id);
    try {
      if (source.kind === 'google') return await this.syncGoogle(id);
      const link = this.store.calendar.link(id);
      if (!link) {
        const message = "The saved link can't be opened. Remove this calendar and add it again.";
        this.store.calendar.fail(id, message);
        throw new CalendarError(message, 409);
      }
      let text: string;
      try {
        text = await this.download(link);
      } catch (error) {
        this.store.calendar.fail(id, (error as Error).message);
        this.changed();
        throw error;
      }
      this.ingest(id, text);
      this.changed();
      return this.store.calendar.source(id)!;
    } finally {
      this.running.delete(id);
    }
  }

  private async syncGoogle(id: string): Promise<CalendarSource> {
    if (!this.google) throw new CalendarError('Google Calendar is not set up on this server.', 409);
    try {
      const { events, skipped } = await this.google.pull(id);
      this.store.calendar.replaceEvents(id, events, { skipped, partial: 0 });
    } catch (error) {
      this.store.calendar.fail(id, (error as Error).message);
      this.changed();
      throw error;
    }
    this.changed();
    return this.store.calendar.source(id)!;
  }

  /** Every link-based or Google calendar not read in the last `olderThan` ms. One failing feed does not stop the rest. */
  async syncAll(olderThan = 0, now = Date.now()): Promise<void> {
    for (const source of this.store.calendar.sources()) {
      if (this.stopped) return;
      if (source.kind === 'file' || (source.lastSync !== null && now - source.lastSync < olderThan)) continue;
      await this.sync(source.id).catch(() => {});
    }
  }

  private check(link: string) {
    try {
      return checkFeedUrl(link);
    } catch (error) {
      throw new CalendarError((error as Error).message);
    }
  }

  private async download(url: string): Promise<string> {
    try {
      const text = await this.fetchFeed(url);
      if (!looksLikeCalendar(text)) throw new FetchRefused("That link didn't give a calendar. Look for one that ends in .ics.");
      return text;
    } catch (error) {
      if (error instanceof FetchRefused) throw new CalendarError(error.message, 422);
      throw new CalendarError("Couldn't reach that calendar link.", 422);
    }
  }

  private ingest(id: string, text: string, now = Date.now()): void {
    const { events, skipped, partial } = parseIcs(text, {
      timeZone: this.store.timeZone(), from: now - BEHIND_MS, to: now + AHEAD_MS,
    });
    this.store.calendar.replaceEvents(id, events, { skipped, partial }, now);
  }
}
