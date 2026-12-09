// Makes closed apps buzz when Lyra calls, using the browser's own push service.
import * as webpush from 'web-push';
import type { CallCenter } from './calls.ts';
import type { Config } from './config.ts';
import type { PushTarget, Store } from './store.ts';
import type { Call, Nudge } from './types.ts';

/** One push buzzes once, so a ringing call is sent again every few seconds. */
const REBUZZ_MS = 8000;

export type PushPayload =
  | { type: 'ring' | 'missed' | 'ended'; id: string; reason: string }
  | { type: 'nudge'; id: string; title: string; body: string };

export type Send = (target: PushTarget, payload: PushPayload) => Promise<void>;

export class Push {
  readonly publicKey: string;
  private repeat: NodeJS.Timeout | null = null;
  private readonly store: Store;
  private readonly send: Send;

  constructor(config: Config, store: Store, send?: Send) {
    this.store = store;
    let keys = store.getSetting<{ publicKey: string; privateKey: string } | null>('vapid', null);
    if (!keys) {
      keys = webpush.generateVAPIDKeys();
      store.setSetting('vapid', keys);
    }
    this.publicKey = keys.publicKey;
    const vapidDetails = {
      subject: config.publicUrl?.startsWith('https://') ? config.publicUrl : 'mailto:owner@example.com',
      ...keys,
    };
    this.send =
      send ??
      (async (target, payload) => {
        // A ring is useless a minute later; a reminder is still worth having after a nap.
        const TTL = payload.type === 'nudge' ? 3600 : 60;
        await webpush.sendNotification(target, JSON.stringify(payload), { vapidDetails, TTL, urgency: 'high', timeout: 10_000 });
      });
  }

  follow(calls: CallCenter): void {
    calls.onChange((call) => {
      if (call.status === 'ringing') this.ring(call);
      else if (call.status === 'missed') this.finish(call, 'missed');
      else if (call.status === 'answered' || call.status === 'declined') this.finish(call, 'ended');
    });
  }

  async nudge({ id, title, body }: Nudge): Promise<void> {
    await this.deliver({ type: 'nudge', id, title, body });
  }

  stop(): void {
    if (this.repeat) clearInterval(this.repeat);
    this.repeat = null;
  }

  private ring(call: Call): void {
    this.stop();
    const buzz = () => void this.deliver({ type: 'ring', id: call.id, reason: call.reason });
    buzz();
    this.repeat = setInterval(buzz, REBUZZ_MS);
    this.repeat.unref();
  }

  private finish(call: Call, type: 'missed' | 'ended'): void {
    this.stop();
    void this.deliver({ type, id: call.id, reason: call.reason });
  }

  private async deliver(payload: PushPayload): Promise<void> {
    await Promise.all(
      this.store.pushTargets().map(async (target) => {
        try {
          await this.send(target, payload);
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          // The browser threw this subscription away.
          if (status === 404 || status === 410) this.store.removePushTarget(target.endpoint);
          else console.error('push failed:', status ?? (error as Error).message);
        }
      }),
    );
  }
}
