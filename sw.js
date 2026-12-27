// Hält die App selbst offline verfügbar. Die Ausgaben speichert Firestore in seinem eigenen Zwischenspeicher.
// Die SDK-Version muss mit der in app.js übereinstimmen.
const CACHE = 'urlaubskasse-2';
const SDK = 'https://www.gstatic.com/firebasejs/13.5.1/';
const APP_FILES = ['./', 'app.js', 'berechnung.js', 'firebase-config.js',
  'manifest.webmanifest', 'icon/favicon.svg', 'icon/icon-192.png'];
const SDK_FILES = ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'].map(f => SDK + f);
const NETWORK_TIMEOUT = 3000;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([...APP_FILES, ...SDK_FILES])));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('urlaubskasse-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.url.startsWith(SDK)) event.respondWith(cacheFirst(request));
  else if (request.url.startsWith(self.registration.scope)) event.respondWith(networkFirst(request));
});

// Eine SDK-Version ändert sich nie.
async function cacheFirst(request) {
  return (await caches.match(request)) || fetch(request);
}

// Neue App-Versionen kommen sofort an. Bei fehlendem oder sehr langsamem Netz gilt die gespeicherte Fassung.
async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  // Der Einladungslink (?kasse=…) ist immer dieselbe Seite.
  const key = request.mode === 'navigate' ? './' : request;
  const cached = await cache.match(key);
  const network = fetch(request).then(response => {
    if (response.ok) cache.put(key, response.clone());
    return response;
  });
  if (!cached) return network;
  const timeout = new Promise(resolve => setTimeout(resolve, NETWORK_TIMEOUT, cached));
  return Promise.race([network.catch(() => cached), timeout]);
}
