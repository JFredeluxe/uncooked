// Lyra ringing you. Calls wait in the database until their time, ring every
// device, and end up answered, declined or missed.
import { inQuietHours } from './automation-engine.ts';
import { DEFAULT_QUIET, type Quiet } from './automations.ts';
import type { Hub } from './hub.ts';
import { rundown } from './rundown.ts';
import type { Store } from './store.ts';
import { nextTimeOfDay } from './time.ts';
import type { Call, CallRecord, Routines } from './types.ts';

export const RING_MS = 45_000;
/** A call that came due while the server was off still rings if it is this fresh. */
const LATE_MS = 10 * 60_000;
const TICK_MS = 1000;

const FOCUS = 'your lock-in';

/** What the call is about, as it reads after "Lyra is calling about". */
export const focusReason = (label: string): string => (label ? `${FOCUS} on ${label}` : FOCUS);

function focusEnd(call: Call): string {
  const minutes = Math.max(1, Math.round((call.at - call.createdAt) / 60_000));
  const on = call.reason.startsWith(`${FOCUS} on `) ? ` on ${call.reason.slice(FOCUS.length + 4)}` : '';
  return `time's up! you locked in for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}${on}. how'd it go?`;
}

/** Cancels any lock-in already counting down and starts a new one. */
export function planFocus(store: Store, minutes: number, label: string): { call: Call; replaced: Call[] } {
  const replaced = store
    .callsWith('scheduled')
    .filter((c) => c.kind === 'focus')
    .flatMap((c) => store.moveCall(c.id, 'scheduled', 'cancelled') ?? []);
  return { call: store.addCall(focusReason(label), Date.now() + minutes * 60_000, 'focus'), replaced };
}

export function openingLine(call: Call, store: Store, now = Date.now()): string {
  if (call.kind === 'daily') return rundown(store.listTasks(), store.timeZone(), now);
  if (call.kind === 'focus') return focusEnd(call);
  return call.reason ? `hey, it's Lyra. calling about ${call.reason}.` : "hey, it's Lyra. what's up?";
}

export class CallCenter {
  private timer: NodeJS.Timeout | null = null;
  private ringTimer: NodeJS.Timeout | null = null;
  private listeners = new Set<(call: Call) => void>();
  private watchers = new Set<() => void>();
  private readonly store: Store;
  private readonly hub: Hub;
  private readonly ringMs: number;

  constructor(store: Store, hub: Hub, ringMs = RING_MS) {
    this.store = store;
    this.hub = hub;
    this.ringMs = ringMs;
  }

  start(): void {
    // Nobody can still be hearing a ring from a previous run of the server.
    for (const call of this.store.callsWith('ringing')) this.miss(call.id, 'ringing');
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.ringTimer) clearTimeout(this.ringTimer);
    this.listeners.clear();
    this.touch();
    this.watchers.clear();
  }

  /** Called every time a call starts or stops ringing. */
  onChange(listener: (call: Call) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Called after anything about the list of calls changes. */
  watch(watcher: () => void): () => void {
    this.watchers.add(watcher);
    return () => void this.watchers.delete(watcher);
  }

  /** For changes made straight to the store, such as by Lyra's tools. */
  touch(): void {
    this.watchers.forEach((watcher) => watcher());
  }

  ringing(): Call | null {
    return this.store.callsWith('ringing')[0] ?? null;
  }

  upcoming(): Call[] {
    return this.store.callsWith('scheduled');
  }

  schedule(reason: string, at: number): Call {
    const call = this.store.addCall(reason, at);
    this.announce(call);
    return call;
  }

  startFocus(minutes: number, label: string): Call {
    const { call, replaced } = planFocus(this.store, minutes, label);
    replaced.forEach((old) => this.announce(old));
    this.announce(call);
    return call;
  }

  stopFocus(): boolean {
    const running = this.upcoming().filter((c) => c.kind === 'focus');
    running.forEach((c) => this.cancel(c.id));
    return running.length > 0;
  }

  /** Switches the daily rundown on, off or to a new time. */
  setDaily(daily: Routines['dailyCall']): void {
    this.store.setSetting('dailyCall', daily);
    this.replanDaily();
  }

  /** After the time or the time zone changes. */
  replanDaily(now = Date.now()): void {
    for (const call of this.upcoming()) if (call.kind === 'daily') this.cancel(call.id);
    this.store.setSetting('dailyPlanned', 0);
    this.planDaily(now);
  }

  /** Keeps the next rundown on the books while it is switched on. */
  private planDaily(now: number): void {
    const { dailyCall } = this.store.routines();
    if (!dailyCall.on || this.upcoming().some((c) => c.kind === 'daily')) return;
    // One that was skipped stays skipped: plan the one after it.
    const after = Math.max(now, this.store.getSetting('dailyPlanned', 0));
    const at = nextTimeOfDay(dailyCall.time, this.store.timeZone(), after);
    this.store.setSetting('dailyPlanned', at);
    this.announce(this.store.addCall('your daily rundown', at, 'daily'));
  }

  tick(now = Date.now()): void {
    this.planDaily(now);
    for (const call of this.upcoming()) {
      if (call.at > now) break;
      if (now - call.at > LATE_MS) this.miss(call.id, 'scheduled');
      else if (call.kind === 'daily' && this.quiet(now)) this.hold(call.id);
      else if (!this.ringing()) this.ring(call.id);
    }
  }

  /**
   * Quiet hours keep Lyra's own rundown from ringing. A call the user asked for
   * (a reminder, a lock-in ending) still rings: they chose that moment.
   */
  private quiet(now: number): boolean {
    return inQuietHours(this.store.getSetting<Quiet>('automationQuiet', DEFAULT_QUIET), now, this.store.timeZone());
  }

  /** Puts the rundown in the chat instead of ringing, and does not buzz any phone. */
  private hold(id: string): void {
    const call = this.store.moveCall(id, 'scheduled', 'missed');
    if (!call) return;
    this.store.setCallNote(id, 'Quiet hours were on, so it did not ring. The rundown is in the chat.');
    this.hub.broadcast({ type: 'call', call, upcoming: this.upcoming() });
    this.touch();
    this.post(openingLine(call, this.store));
  }

  /** The user phoned Lyra. Kept so it shows up in the history. */
  startOutgoing(): CallRecord {
    const record = this.store.startOutgoingCall();
    this.hub.broadcast({ type: 'call', call: record, upcoming: this.upcoming() });
    return record;
  }

  /** Called when either side hangs up. */
  end(id: string): CallRecord | null {
    const record = this.store.endCall(id);
    if (record) this.hub.broadcast({ type: 'call', call: record, upcoming: this.upcoming() });
    return record;
  }

  answer(id: string): (Call & { opening: string }) | null {
    const call = this.settle(id, 'answered');
    if (!call) return null;
    this.store.markCallStarted(call.id);
    this.store.setSetting('lastCall', { reason: call.reason, answeredAt: Date.now() });
    // Remembered, so the screen and the chat say exactly the same thing.
    const opening = openingLine(call, this.store);
    this.post(opening);
    return Object.assign(call, { opening });
  }

  decline(id: string): Call | null {
    const call = this.settle(id, 'declined');
    if (call?.kind) this.post(openingLine(call, this.store));
    else if (call?.reason) this.post(`all good, you're busy. i was calling about ${call.reason} btw`);
    return call;
  }

  cancel(id: string): Call | null {
    const call = this.store.moveCall(id, 'scheduled', 'cancelled');
    if (call) this.announce(call);
    return call;
  }

  private ring(id: string): void {
    const call = this.store.moveCall(id, 'scheduled', 'ringing');
    if (!call) return;
    this.ringTimer = setTimeout(() => this.miss(call.id, 'ringing'), this.ringMs);
    this.ringTimer.unref();
    this.announce(call);
  }

  private settle(id: string, to: 'answered' | 'declined'): Call | null {
    const call = this.store.moveCall(id, 'ringing', to);
    if (!call) return null;
    if (this.ringTimer) clearTimeout(this.ringTimer);
    this.announce(call);
    return call;
  }

  private miss(id: string, from: 'ringing' | 'scheduled'): void {
    const call = this.store.moveCall(id, from, 'missed');
    if (!call) return;
    this.announce(call);
    this.post(
      call.kind
        ? openingLine(call, this.store)
        : `tried calling you${call.reason ? ` about ${call.reason}` : ''}. hit the phone button whenever you're free`,
    );
  }

  private post(text: string): void {
    this.hub.broadcast({ type: 'message', message: this.store.addMessage({ role: 'assistant', text }) });
  }

  private announce(call: Call): void {
    this.hub.broadcast({ type: 'call', call, upcoming: this.upcoming() });
    this.listeners.forEach((listener) => listener(call));
    this.touch();
  }
}
