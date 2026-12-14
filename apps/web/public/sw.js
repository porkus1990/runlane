/*
 * Service worker for Web Push only; it caches nothing.
 * Push API: https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/push_event
 * https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/notificationclick_event
 */
/* global self */
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('push', (event) => {
  const data = event.data?.json() ?? {};
  event.waitUntil(
    self.registration.showNotification(data.title ?? 'Runlane', {
      body: data.body ?? '',
      icon: '/icon-192.png',
      data: { path: data.path ?? '/' },
    }),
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
