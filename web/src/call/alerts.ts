// Notifications for calls that arrive while the app is closed.
import { api } from '../api.ts';

export const alertsSupported = (): boolean =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export const alertsAllowed = (): boolean => alertsSupported() && Notification.permission === 'granted';

const bytes = (base64url: string): Uint8Array<ArrayBuffer> => {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)), (c) => c.charCodeAt(0));
};

async function subscribe(pushKey: string): Promise<void> {
  const registration = await navigator.serviceWorker.ready;
  const key = bytes(pushKey);
  let subscription = await registration.pushManager.getSubscription();
  // A subscription made for a different server key no longer works.
  const old = subscription?.options.applicationServerKey;
  if (subscription && old && new Uint8Array(old).join() !== key.join()) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api('PUT', '/api/push', subscription.toJSON());
}

/** Must run from a tap, because it may ask for permission. */
export async function enableAlerts(pushKey: string): Promise<void> {
  if ((await Notification.requestPermission()) !== 'granted') {
    throw new Error('Notifications are blocked. Allow them for this app in your browser settings.');
  }
  try {
    await subscribe(pushKey);
  } catch {
    throw new Error("This browser wouldn't set up notifications. Try Chrome or Edge.");
  }
}

/** Quietly re-registers on start, so a re-paired device keeps getting calls. */
export function syncAlerts(pushKey: string): void {
  if (alertsAllowed()) void subscribe(pushKey).catch(() => {});
}
