// Tellwind's service worker (release 0.14): notifications only (Web Push). There is no fetch handler on
// purpose: nothing is cached, pages and data load from the server exactly as without it.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

// The moments in a text ("{2026-06-13T15:00:00.000Z}") in the device's own time: "17:00" today, "Thu 17:00" on another day,
// with the date from six days away. Twin of `zoneClock` in server/src/notify/clock.ts.
function withClock(text) {
  const now = new Date()
  return text.replace(/\{(\d{4}-\d\d-\d\dT[\d:.]+Z)\}/g, (_, iso) => {
    const at = new Date(iso)
    const fmt = (options) => new Intl.DateTimeFormat('en-GB', options).format(at)
    // 24 hours or am/pm as the device has it, like the app
    const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(at)
    if (at.toDateString() === now.toDateString()) return time
    const far = Math.abs(at - now) >= 6 * 24 * 3600 * 1000
    return `${fmt({ weekday: 'short' })} ${far ? `${fmt({ day: 'numeric', month: 'short' })} ` : ''}${time}`
  })
}

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    // not ours: show a plain notice
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Tellwind', {
      body: data.clock ? withClock(data.clock) : data.body || '',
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
