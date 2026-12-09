// Lyra ringing you. Calls wait in the database until their time, ring every
// device, and end up answered, declined or missed.
import type { Hub } from './hub.ts';
import type { Store } from './store.ts';
import type { Call } from './types.ts';

export const RING_MS = 45_000;
/** A call that came due while the server was off still rings if it is this fresh. */
const LATE_MS = 10 * 60_000;
const TICK_MS = 1000;

export const openingLine = (call: Call): string =>
  call.reason ? `Hey, it's Lyra. I'm calling about ${call.reason}.` : "Hey, it's Lyra. What's up?";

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

  tick(now = Date.now()): void {
    for (const call of this.upcoming()) {
      if (call.at > now) break;
      if (now - call.at > LATE_MS) this.miss(call.id, 'scheduled');
      else if (!this.ringing()) this.ring(call.id);
    }
  }

  answer(id: string): Call | null {
    const call = this.settle(id, 'answered');
    if (!call) return null;
    this.store.setSetting('lastCall', { reason: call.reason, answeredAt: Date.now() });
    this.post(openingLine(call));
    return call;
  }

  decline(id: string): Call | null {
    const call = this.settle(id, 'declined');
    if (call?.reason) this.post(`No worries, you were busy. I was calling about ${call.reason}.`);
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
    this.post(`I tried calling you${call.reason ? ` about ${call.reason}` : ''}. Tap the phone whenever you're free.`);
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
