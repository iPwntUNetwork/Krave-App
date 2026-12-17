// KRAVE service worker — app shell caching and opt-in web push notifications.
const CACHE = 'krave-v3';
const SHELL = ['/', '/index.html', '/manifest.json', '/icon.png', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/krave-editorial.jpg'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Never cache API or socket traffic
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/socket.io') || url.pathname.startsWith('/uploads')) return;
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('/index.html')))
  );
});

self.addEventListener('push', (e) => {
  let notification = {};
  try { notification = e.data ? e.data.json() : {}; } catch { notification = {}; }
  e.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const visibleClient = clients.find((client) => client.visibilityState === 'visible' && client.focused);
    if (visibleClient) {
      visibleClient.postMessage({ type: 'push-notification', notification });
      return;
    }
    await self.registration.showNotification(notification.title || 'KRAVE', {
      body: notification.body || 'You have a new notification.',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: notification.type || 'krave-notification',
      data: { url: notification.url || '/' },
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const targetUrl = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      if (new URL(client.url).origin === self.location.origin && 'focus' in client) {
        await client.navigate(targetUrl).catch(() => {});
        return client.focus();
      }
    }
    return self.clients.openWindow(targetUrl);
  })());
});
