/*
 * Service worker for Web Push only; it caches nothing.
 * Push API: https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/push_event
 * https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/notificationclick_event
 */
/* global self */
self.addEventListener('install', () => self.skipWaiting());

/** Turns a push payload into notification fields; never throws, invalid data gives neutral defaults. */
function parsePush(event) {
  let data;
  try {
    data = event.data ? event.data.json() : null;
  } catch {
    data = null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) data = {};
  const text = (value, max, fallback) =>
    typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback;
  // Only same-origin paths ("/x", not "//host") are kept; the click handler checks again.
  const path =
    typeof data.path === 'string' && /^\/(?!\/)/.test(data.path) ? data.path.slice(0, 500) : '/';
  return { title: text(data.title, 100, 'Runlane'), body: text(data.body, 300, ''), path };
}

self.addEventListener('push', (event) => {
  const { title, body, path } = parsePush(event);
  event.waitUntil(
    self.registration.showNotification(title, { body, icon: '/icon-192.png', data: { path } }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let url = new URL(event.notification.data?.path ?? '/', self.location.origin);
  if (url.origin !== self.location.origin) url = new URL('/', self.location.origin);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((client) => client.url === url.href);
      return open ? open.focus() : self.clients.openWindow(url.href);
    })(),
  );
});
