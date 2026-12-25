// The web app was served from the root of the site before it moved to app/, where it registers a
// service worker of its own. This one takes the place of the old one and removes it.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.registration.unregister()));
