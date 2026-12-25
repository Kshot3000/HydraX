// Lets the app open without a connection. Balances and payments always come from the network and are never kept here.
// The build fills in the two lines below (see vite.config.ts).
const VERSION = '__VERSION__'
const FILES = ['__FILES__']
const PAGE = new URL('app.html', self.registration.scope).href
const ASSETS = new URL('assets/', self.registration.scope).href
const PATIENCE = 3000

self.addEventListener('install', (e) => {
  self.skipWaiting()
  // Past the browser's own cache, so that the page and its files belong together.
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))))
})

self.addEventListener('activate', (e) => {
  const clean = async () => {
    for (const key of await caches.keys()) if (key.startsWith('hydrax-') && key !== VERSION) await caches.delete(key)
    await self.clients.claim()
  }
  e.waitUntil(clean())
})

/** The newest page when the network answers in time, otherwise the kept one. */
async function page(request) {
  const kept = await caches.match(PAGE)
  if (!kept) return fetch(request)
  const late = new Promise((done) => setTimeout(done, PATIENCE, kept))
  const fresh = fetch(request).then(
    (r) => (r.status < 500 ? r : kept),
    () => kept,
  )
  return Promise.race([fresh, late])
}

self.addEventListener('fetch', (e) => {
  const { request } = e
  if (request.method !== 'GET') return
  const url = request.url.split(/[?#]/)[0]
  if (request.mode === 'navigate' && url === PAGE) e.respondWith(page(request))
  // Names of these files change with their contents, so a kept one is never out of date.
  else if (url.startsWith(ASSETS)) e.respondWith(caches.match(url).then((kept) => kept ?? fetch(request)))
})
