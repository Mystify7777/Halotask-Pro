/* =============================================================
   HaloTasks Service Worker
   - Caches the app shell for offline/fast loads
   - Handles Web Push events and shows notifications
   - Handles notificationclick to bring the app into focus
   ============================================================= */

const CACHE_NAME = 'halotasks-shell-v1';
const SHELL_URLS = ['/', '/index.html'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_URLS)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
      ),
    ),
  );

  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.url.includes('/api/')) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match('/index.html')));
    return;
  }

  event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
});

/**
 * Where a notification click may go (P8c). The payload's `url` is accepted ONLY when it parses and is on this app's own origin; the
 * result is the path, query and fragment of the PARSED address, never the candidate text (so `/\\evil.example`, `//evil.example`,
 * other schemes and malformed values are parsed, not pattern-matched). Anything else, and any path that could be read as a
 * protocol-relative address (it starts with two slashes, as `/.//evil.example` does after the dot segment is resolved), becomes '/'.
 */
function safeTarget(candidate) {
  if (typeof candidate !== 'string' || candidate === '') return '/';
  let parsed;
  try {
    parsed = new URL(candidate, self.location.origin);
  } catch {
    return '/';
  }
  if (parsed.origin !== self.location.origin) return '/';
  const target = parsed.pathname + parsed.search + parsed.hash;
  if (target.startsWith('//')) return '/';
  return target;
}

self.addEventListener('push', (event) => {
  if (!event.data) {
    return;
  }

  let payload;
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'HaloTasks', body: event.data.text(), tag: 'halotask-push' };
  }

  const { title = 'HaloTasks', body = '', tag = 'halotask-push' } = payload;

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      renotify: true,
      data: { url: safeTarget(payload.url) },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const targetUrl = event.notification.data?.url ?? '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes(targetUrl) && 'focus' in client) {
          return client.focus();
        }
      }

      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }

      return undefined;
    }),
  );
});