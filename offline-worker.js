/* Install only when the player requests an offline copy. Never handle other
 * sites under the same GitHub Pages origin, account requests or API traffic. */
const root = new URL(self.registration.scope)
const namespace = 'hearthforge-duel-v1:' + root.pathname
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

let database
function connect() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(namespace, 1)
    // The worker is read-only. An uninstalled game should fall back to the site.
    open.onupgradeneeded = () => open.transaction.abort()
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      db.onclose = () => { database = undefined }
      db.onversionchange = () => { database = undefined; db.close() }
      resolve(db)
    }
  })
}

async function local(path) {
  try {
    const db = await (database ??= connect())
    // Read the path and its verified bytes in one transaction so a background
    // update cannot remove the asset between reads.
    const item = await new Promise((resolve, reject) => {
      const tx = db.transaction(['paths', 'files'])
      tx.onabort = () => reject(tx.error)
      const key = tx.objectStore('paths').get(path)
      key.onsuccess = () => {
        if (!key.result) { resolve(undefined); return }
        const read = tx.objectStore('files').get(key.result)
        read.onsuccess = () => resolve(read.result)
      }
    })
    if (item) return new Response(item.data, { headers: { 'Content-Type': item.type } })
  } catch { database = undefined }
}

async function networkFirst(request, path) {
  const saved = await local(path)
  if (!saved) return fetch(request)
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 4500)
  try {
    const live = await fetch(request, { signal: abort.signal })
    return live.ok ? live : saved
  } catch {
    return saved
  } finally { clearTimeout(timer) }
}

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET' || request.headers.has('range')) return
  const url = new URL(request.url)
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return
  const path = url.pathname.slice(root.pathname.length)
  if (request.mode === 'navigate' && (path === '' || path === 'index.html')) {
    event.respondWith(networkFirst(request, 'index.html'))
    return
  }
  if (url.search) return
  if (path === 'cards/cards.json') {
    event.respondWith(networkFirst(request, path))
  } else if (path.startsWith('assets/') || path.startsWith('ui/cartoon/') || path === 'app.webmanifest') {
    if (request.cache === 'no-store' || request.cache === 'reload') event.respondWith(networkFirst(request, path))
    else event.respondWith(local(path).then(saved => saved || fetch(request)))
  }
})
