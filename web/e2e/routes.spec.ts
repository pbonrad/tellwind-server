import { expect, test } from '@playwright/test'
import { E2E } from './data.ts'
import { stubMapHosts } from './map-stub.ts'

const FILE = `<gpx version="1.1" creator="Navionics Boating App"><rte><name>Kiel - Laboe</name><time>1760000000</time>
  <rtept lat="54.3288" lon="10.1483"/><rtept lat="54.3891" lon="10.1971"/><rtept lat="54.4034" lon="10.2191"/></rte></gpx>`

test('routes: preview a file, import it, find it, delete it', async ({ page }) => {
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  await page.getByRole('navigation', { name: 'Main' }).filter({ visible: true }).getByRole('link', { name: 'Routes' }).click()
  await expect(page.getByRole('heading', { name: 'No routes yet' })).toBeVisible()

  await page.getByRole('button', { name: 'Import' }).click()
  const dialog = page.getByRole('dialog', { name: 'Import routes' })
  await dialog.getByLabel('Choose a file').setInputFiles({ name: 'plan.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(FILE) })
  await expect(dialog.getByRole('listitem')).toContainText('Kiel ↔ Laboe')
  await dialog.getByRole('button', { name: 'Import 1 route' }).click()
  await expect(page.getByText('1 route added.')).toBeVisible()

  await page.getByRole('searchbox').fill('laboe')
  await page.getByRole('link', { name: /Kiel ↔ Laboe/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Kiel ↔ Laboe' })).toBeVisible()
  await expect(page.getByText('Navionics Boating App')).toBeVisible()

  // the history in the second tab; the weather along the route (0.16, simulated weather) first and open (2026-12-17): arrival from the planning speed
  // (set in Settings only), the charts move an outlined boat along the route on the map
  await page.getByRole('tab', { name: 'History' }).click()
  await expect(page).toHaveURL(/\?tab=history$/)
  await expect(page.getByText('No track has gone from one end of this route to the other yet.')).toBeVisible()
  await page.getByRole('tab', { name: 'Weather' }).click()
  await expect(page.getByRole('tab', { name: 'Weather', selected: true })).toBeVisible()
  const weather = page.getByRole('region', { name: 'Weather along the route' })
  const arrives = weather.getByText(/^Arrives/)
  await expect(arrives).toBeVisible()
  await expect(weather.getByRole('link', { name: '5.0 kn: no planning speed is set for the boat. Change it in Settings.' })).toHaveAttribute('href', '/settings')
  // the departure's own picker (2026-12-17): opens on the written time, a later day asks again, "Done" closes it
  const when = weather.locator('.route-depart-when')
  await expect(when).toHaveAccessibleName(/^Departure: Now/)
  await when.click()
  const days = weather.getByRole('group', { name: 'Day' })
  await expect(days.getByRole('button', { name: 'Today' })).toHaveAttribute('aria-pressed', 'true')
  if (process.env.PICKER_SHOT) await page.screenshot({ path: `${process.env.PICKER_SHOT}-${page.viewportSize()!.width}.png` })
  await days.getByRole('button').nth(1).click()
  await expect(days.getByRole('button').nth(1)).toHaveAttribute('aria-pressed', 'true')
  await weather.getByRole('button', { name: 'Done' }).click()
  await expect(weather.getByRole('group', { name: 'Day' })).toHaveCount(0)
  await expect(when).not.toHaveText(/^Now/)
  await weather.getByRole('button', { name: 'Now', exact: true }).click()
  // ⇅ beside the passage's ends sails the other way (0.18.1)
  await weather.getByRole('button', { name: 'Kiel → Laboe. Sail Laboe → Kiel instead' }).click()
  await expect(weather.getByRole('button', { name: 'Laboe → Kiel. Sail Kiel → Laboe instead' })).toBeVisible()
  await expect(weather.locator('.route-weather-table tbody tr').first()).toBeVisible()
  const chart = weather.locator('.time-chart').first()
  await chart.evaluate((el) => el.scrollIntoView({ block: 'center' })) // not behind the action bar fixed to the bottom
  const box = (await chart.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.locator('.map-boat-expected')).toHaveCount(1)
  // back to the history, the header stays; the map loses the weather's marks
  await page.getByRole('tab', { name: 'History' }).click()
  await expect(page).toHaveURL(/\?tab=history$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Kiel ↔ Laboe' })).toBeVisible()
  await expect(page.locator('.map-boat-expected')).toHaveCount(0)
  await page.getByRole('button', { name: 'Delete route' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete route' }).click()
  await expect(page.getByRole('heading', { name: 'No routes yet' })).toBeVisible()
})

test('route weather: a tapped alert puts its worst moment on the charts and the map; phones show only the boat\'s badge', async ({ page }) => {
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const { boats } = (await (await page.request.get('/api/v1/boats')).json()) as { boats: Array<{ id: string }> }
  const boatId = boats[0]!.id
  const added = await page.request.post(`/api/v1/boats/${boatId}/routes`, { data: Buffer.from(FILE), headers: { 'content-type': 'application/octet-stream' } })
  expect(added.status()).toBe(201)
  const routeId = ((await added.json()) as { routes: Array<{ route: { id: string } }> }).routes[0]!.route.id
  try {
    // the simulator's weather, with one known alert put in: poor visibility at its worst at a full hour under way
    await page.route(/\/routes\/\d+\/weather/, async (route) => {
      const res = await route.fetch()
      const body = await res.json()
      const under = body.timeline.filter((s: { phase: string; ts: string }) => s.phase === 'passage' && new Date(s.ts).getUTCMinutes() === 0)
      const at = under[Math.floor(under.length / 2)] ?? body.timeline.find((s: { phase: string }) => s.phase === 'passage')
      body.rating.warnings = [
        { kind: 'visibility', from: at.ts, to: at.ts, fromAlong: at.along, toAlong: at.along, peak: 900, peakAt: at.ts, counts: false },
      ]
      await route.fulfill({ response: res, json: body })
    })
    await page.goto(`/boats/${boatId}/routes/${routeId}`)
    const weather = page.getByRole('region', { name: 'Weather along the route' })
    const alert = weather.getByRole('button', { name: /^Poor visibility, down to/ })
    await expect(alert).toBeVisible()
    const when = (await alert.locator('.alert-when').textContent())!
    await alert.click()
    await expect(alert).toHaveAttribute('aria-current', 'true')
    // the charts' crosshair at that moment (their caption names it) and the outlined boat there on the map
    const hhmm = when.split(' ').at(-1)!
    await expect(weather.locator('.topic-panel .history-when')).toContainText(hhmm)
    await expect(page.locator('.map-boat-expected')).toHaveCount(1)
    await expect(page.locator('.map-expected-wind:not(.map-topic-badge)')).toHaveCount(1) // the boat's own badge
    // below 600 px the markers' badges are hidden, only the boat's shows (0.18.1, UX U4); wider they show
    const narrow = page.viewportSize()!.width < 600
    if (narrow) await expect(page.locator('.map-topic-badge:visible')).toHaveCount(0)
    else expect(await page.locator('.map-topic-badge:visible').count()).toBeGreaterThan(0)
  } finally {
    await page.unroute(/\/routes\/\d+\/weather/)
    await page.request.delete(`/api/v1/boats/${boatId}/routes/${routeId}`)
  }
})

test('route wind: the overlay opens at the departure hour and follows the moment pointed at in the table (0.21)', async ({ page }) => {
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const { boats } = (await (await page.request.get('/api/v1/boats')).json()) as { boats: Array<{ id: string }> }
  const boatId = boats[0]!.id
  const added = await page.request.post(`/api/v1/boats/${boatId}/routes`, { data: Buffer.from(FILE), headers: { 'content-type': 'application/octet-stream' } })
  expect(added.status()).toBe(201)
  const routeId = ((await added.json()) as { routes: Array<{ route: { id: string } }> }).routes[0]!.route.id
  try {
    const asked: string[] = []
    page.on('request', (r) => r.url().includes('/weather/wind') && asked.push(r.url()))
    await page.goto(`/boats/${boatId}/routes/${routeId}`)
    const weather = page.getByRole('region', { name: 'Weather along the route' })
    await expect(weather.locator('.topic-table')).toBeVisible()
    await page.locator('.map-wind-toggle').click()
    const time = page.locator('.wind-time-long')
    await expect(time).toBeVisible()
    expect(new URL(asked[0]!).searchParams.get('hours')).toBe('168')
    // a day later: the overlay goes along
    const later = weather.getByRole('button', { name: 'An hour later' })
    for (let i = 0; i < 24; i++) await later.click()
    const row = (n: number) => weather.locator('.topic-table tbody tr').filter({ hasText: /\d\d:\d\d/ }).nth(n)
    await expect(row(0)).toBeVisible()
    const hour = async (n: number) => /(\d\d):\d\d/.exec((await row(n).textContent())!)![1]!
    // the departure's hour, a day ahead (more than the dashboard's 48 h would not matter here, the day must)
    await expect(time).toContainText(`${await hour(0)}:00`)
    // pointing at a later row: that hour
    const last = (await weather.locator('.topic-table tbody tr').filter({ hasText: /\d\d:\d\d/ }).count()) - 1
    await row(last).hover()
    await expect(time).toContainText(`${await hour(last)}:00`)
  } finally {
    await page.request.delete(`/api/v1/boats/${boatId}/routes/${routeId}`)
  }
})
