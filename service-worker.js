// service-worker.js — Fix 307
// De app registreert geen service worker meer. Toestellen die nog een oude versie hebben
// (met eigen caches die soms oude bestanden gaven) ruimen die hierdoor op: alle caches weg
// en de service worker meldt zichzelf af. Daarna gaat alles gewoon via het netwerk.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try { for (const k of await caches.keys()) await caches.delete(k); } catch {}
    try { await self.registration.unregister(); } catch {}
    try { for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url); } catch {}
  })());
});
