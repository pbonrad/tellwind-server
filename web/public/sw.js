// Tellwind's service worker (release 0.14): notifications only (Web Push). There is no fetch handler on
// purpose: nothing is cached, pages and data load from the server exactly as without it.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    // not ours: show a plain notice
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Tellwind', {
      body: data.body || '',
      tag: data.tag,
      icon: '/icon-192.png',
      data: { url: data.url || '/' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const open = windows.find((w) => w.url === url)
      if (open) return open.focus()
      return self.clients.openWindow(url)
    })(),
  )
})
