/** Deletes this group's file store left by workbox 2 (releases up to v3.50.3); release-pwa.sh adds this to the service worker. */
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.delete('workbox-precaching-revisioned-v1-' + self.registration.scope))
})
