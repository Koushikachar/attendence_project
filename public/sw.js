// Minimal service worker: makes the app installable. Data is always live (no API caching), so attendance is never stale.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
