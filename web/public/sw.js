// Keeps the app opening instantly. Chats and photos (/api) are never cached.
const CACHE = 'uncooked-v4';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

async function keep(request, response) {
  if (response.ok) (await caches.open(CACHE)).put(request, response.clone());
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  // Built files have a hash in their name, so a cached copy is always right.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request).then((hit) => hit ?? fetch(request).then((res) => keep(request, res))));
    return;
  }

  // Everything else: newest from the server, cached copy if offline.
  const key = request.mode === 'navigate' ? '/' : request;
  event.respondWith(
    fetch(request)
      .then((res) => keep(key, res))
      .catch(async () => (await caches.match(key)) ?? Response.error()),
  );
});

// --- calls and reminders ---

self.addEventListener('push', (event) => {
  const call = event.data?.json() ?? {};
  if (call.type === 'nudge') {
    event.waitUntil(
      self.registration.showNotification(call.title, {
        tag: `nudge-${call.id}`, body: call.body, icon: '/icons/icon-192.png', data: { id: call.id, ringing: false },
      }),
    );
    return;
  }
  const tag = `call-${call.id}`;
  const base = { tag, icon: '/icons/icon-192.png', data: { id: call.id, ringing: call.type === 'ring' } };
  const about = call.reason ? `About ${call.reason}` : '';

  event.waitUntil(
    (async () => {
      if (call.type === 'ring') {
        // If the app is on screen it is already ringing, so don't make two noises.
        const windows = await self.clients.matchAll({ type: 'window' });
        const onScreen = windows.some((w) => w.visibilityState === 'visible' && w.focused);
        await self.registration.showNotification('Lyra is calling', {
          ...base,
          body: about || 'Tap to answer',
          requireInteraction: true,
          ...(onScreen ? { silent: true } : { renotify: true, vibrate: [800, 300, 800, 300, 800] }),
          actions: [{ action: 'answer', title: 'Answer' }, { action: 'decline', title: 'Decline' }],
        });
      } else if (call.type === 'missed') {
        await self.registration.showNotification('Missed call from Lyra', { ...base, body: about });
      } else {
        // Answered or declined somewhere: every push has to show something, so swap it quietly and clear it.
        await self.registration.showNotification('Call ended', { ...base, silent: true });
        for (const shown of await self.registration.getNotifications({ tag })) shown.close();
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { id, ringing } = event.notification.data ?? {};
  if (event.action === 'decline') {
    event.waitUntil(fetch(`/api/calls/${id}/decline`, { method: 'POST' }));
    return;
  }
  event.waitUntil(
    (async () => {
      const [open] = await self.clients.matchAll({ type: 'window' });
      if (!open) return self.clients.openWindow(ringing ? `/#answer=${id}` : '/');
      await open.focus();
      if (ringing) open.postMessage({ type: 'answer', id });
    })(),
  );
});
