import AxeBuilder from '@axe-core/playwright'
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
  const when = page.locator('.route-depart-when')
  await expect(when).toHaveAccessibleName(/^Departure: Now/)
  await when.click()
  const days = page.getByRole('group', { name: 'Day' })
  await expect(days.getByRole('button', { name: 'Today' })).toHaveAttribute('aria-pressed', 'true')
  if (process.env.PICKER_SHOT) await page.screenshot({ path: `${process.env.PICKER_SHOT}-${page.viewportSize()!.width}.png` })
  await days.getByRole('button').nth(1).click()
  await expect(days.getByRole('button').nth(1)).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('group', { name: 'Day' })).toHaveCount(0)
  await expect(when).not.toHaveText(/^Now/)
  await page.getByRole('button', { name: 'Now', exact: true }).click()
  // ⇅ beside the passage's ends sails the other way (0.18.1)
  await weather.getByRole('button', { name: 'Kiel → Laboe. Sail Laboe → Kiel instead' }).click()
  await expect(weather.getByRole('button', { name: 'Laboe → Kiel. Sail Kiel → Laboe instead' })).toBeVisible()
  await expect(weather.locator('.topic-panel canvas').first()).toBeVisible()
  const chart = weather.locator('.time-chart').first()
  await chart.evaluate((el) => el.scrollIntoView({ block: 'center' })) // not behind the action bar fixed to the bottom
  const box = (await chart.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.locator('.map-boat-expected')).toHaveCount(1)
  // dragged sideways (2026-12-19, owner's decision): left is a later departure, read along while dragging and asked
  // for on release; right again past now stops at now. A finger swipes the same way on phones.
  let y = box.y + box.height / 2
  const later = page.waitForRequest((r) => /\/routes\/[^/]+\/weather\?.*depart=/.test(r.url()))
  const isPhone = test.info().project.name === 'phone'
  const drag = async (fromX: number, toX: number) => {
    if (!isPhone) {
      await page.mouse.move(fromX, y)
      await page.mouse.down()
      await page.mouse.move(toX, y, { steps: 8 })
      return () => page.mouse.up()
    }
    const cdp = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    await touch('touchStart', fromX)
    for (let i = 1; i <= 8; i++) await touch('touchMove', fromX + ((toX - fromX) * i) / 8)
    return () => touch('touchEnd', toX)
  }
  if (process.env.DRAG_SHOT) await page.screenshot({ path: `${process.env.DRAG_SHOT}-before-${page.viewportSize()!.width}.png` })
  const release = await drag(box.x + box.width * 0.75, box.x + box.width * 0.3)
  await expect(when).not.toHaveAccessibleName(/^Departure: Now/)
  if (process.env.DRAG_SHOT) await page.waitForTimeout(1500) // resting: the dragged departure's answer is in
  if (process.env.DRAG_SHOT) await page.screenshot({ path: `${process.env.DRAG_SHOT}-${page.viewportSize()!.width}.png` })
  await release()
  await later
  await expect(when).not.toHaveAccessibleName(/^Departure: Now/)
  // another departure may have more to say above the chart (an arrival after dark), which moves it down
  await weather.locator('.route-weather-body:not(.updating)').waitFor()
  await chart.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  y = (await chart.boundingBox())!.y + box.height / 2
  await (await drag(box.x + box.width * 0.1, box.x + box.width * 0.95))()
  await expect(when).toHaveAccessibleName(/^Departure: Now/)
  // the y axis holds through a drag, back to where it began too, resting while answers come in: it only grows
  // (owner's report 2026-12-19: it shrank under the drag)
  if (!isPhone) {
    const yMax = async () => Number(await chart.getAttribute('data-y-max'))
    const seen = [await yMax()]
    await page.mouse.move(box.x + box.width * 0.75, y)
    await page.mouse.down()
    for (const to of [0.3, 0.95, 0.5]) {
      await page.mouse.move(box.x + box.width * to, y, { steps: 8 })
      await page.waitForTimeout(800) // resting: the departure under the pointer is asked for
      seen.push(await yMax())
    }
    await page.mouse.up()
    seen.forEach((v, i) => expect(v, `y axis ${seen.join(' → ')}`).toBeGreaterThanOrEqual(seen[i - 1] ?? v))
  }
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
    // the map moves to the alert's stretch and is in view, on phones too (2026-12-27)
    await expect(page.getByRole('button', { name: 'Show all' })).toBeVisible()
    await expect(page.locator('.boat-map')).toBeInViewport({ ratio: 0.5 })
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

test('best departures (2026-12-19): a suggestion and a cell of the strip set the departure', async ({ page }) => {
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
    await page.goto(`/boats/${boatId}/routes/${routeId}`)
    const weather = page.getByRole('region', { name: 'Weather along the route' })
    const best = weather.getByRole('region', { name: 'Best departures' })
    // a click sent to the element itself, not to a point on the screen: on a phone the pinned departure and the bars
    // cover parts of the page, and a new departure scrolls the page (CI: the pointer kept landing on other cells, an
    // icon and the account menu until the test timed out)
    const tap = async (l: ReturnType<typeof page.locator>) => {
      await expect(l).toBeVisible()
      await l.dispatchEvent('click')
    }
    // closed at first (owner's wish), opened on a tap
    await expect(best.locator('.departure-strip')).toHaveCount(0)
    await best.getByRole('button', { name: 'Best departures' }).click()
    const first = best.locator('.best-departure').first()
    await expect(first).toBeVisible()
    // a week of hours, a row per day
    expect(await best.locator('.departure-cell').count()).toBeGreaterThan(140)
    // the filter pills keep their size on and off; the suggestions keep two lines each (owner's wishes)
    const pill = best.getByRole('button', { name: 'Depart in daylight' })
    const off = (await pill.boundingBox())!
    await tap(pill)
    await expect(pill).toHaveAttribute('aria-pressed', 'true')
    const on = (await pill.boundingBox())!
    expect([on.width, on.height]).toEqual([off.width, off.height])
    await tap(pill)
    await expect(pill).toHaveAttribute('aria-pressed', 'false')
    const lineHeights = await best.locator('.best-departure').evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height))
    expect(new Set(lineHeights.map((h) => Math.round(h))).size).toBe(1)
    // … whatever the hours suggested: the longest texts of a 24-hour and a 12-hour clock, at every level (2026-12-24: the
    // rows folded to three lines on CI only, by the time of day)
    const folded = await best.locator('.best-departures-list').evaluate((list) => {
      const li = list.querySelector('li')!.cloneNode(true) as HTMLElement
      list.append(li)
      const row = li.querySelector('.best-departure')!
      const height = (when: string, across: boolean, word: string) => {
        row.className = ['best-departure', across && 'across', when.length > 20 && 'long'].filter(Boolean).join(' ')
        row.querySelector('.best-departure-when')!.textContent = when
        row.querySelector('.level-badge > strong + span')!.textContent = word
        return row.getBoundingClientRect().height
      }
      const two = height('Thu 13:00', false, 'Easy')
      const out: string[] = []
      for (const word of ['Easy', 'Light', 'Sustained', 'Demanding', 'Dangerous']) {
        for (const when of ['Wed 00:00–10:00', 'Wed 12:00–Thu 00:00', 'Wed 12:00 AM–10:00 AM', 'Wed 12:00 PM–Thu 12:00 AM']) {
          const h = height(when, when.includes('Thu'), word)
          if (Math.abs(h - two) > 2) out.push(`${when} ${word}: ${h} px, not ${two}`)
        }
      }
      li.remove()
      return out
    })
    expect(folded).toEqual([])
    if (process.env.BEST_SHOT) await page.screenshot({ path: `${process.env.BEST_SHOT}-${page.viewportSize()!.width}.png`, fullPage: true })
    const when = page.locator('.route-depart-when')
    const asked = page.waitForRequest((r) => /\/routes\/[^/]+\/weather\?.*depart=/.test(r.url()))
    await tap(first)
    await asked
    await expect(first).toHaveAttribute('aria-current', 'true')
    await expect(when).not.toHaveAccessibleName(/^Departure: Now/)
    await expect(best.locator('.departure-cell[aria-pressed="true"]')).toHaveCount(1)
    // a cell further on: its hour is the departure
    const cell = best.locator('.departure-cell').nth(30)
    await tap(cell)
    await expect(cell).toHaveAttribute('aria-pressed', 'true')
  } finally {
    await page.request.delete(`/api/v1/boats/${boatId}/routes/${routeId}`)
  }
})

test('route wind: the overlay opens at the departure hour and follows the moment pointed at on the chart (0.21)', async ({ page }) => {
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
    await expect(weather.locator('.topic-panel canvas').first()).toBeVisible()
    await page.locator('.map-wind-toggle').click()
    const time = page.locator('.wind-time-long')
    await expect(time).toBeVisible()
    expect(new URL(asked[0]!).searchParams.get('hours')).toBe('168')
    // a day later: the overlay goes along
    const later = page.getByRole('button', { name: 'An hour later' })
    for (let i = 0; i < 24; i++) await later.click()
    const row = (n: number) => weather.locator('.topic-table tbody tr').filter({ hasText: /\d{1,2}:\d\d/ }).nth(n)
    await expect(row(0)).toBeAttached()
    const hour = async (n: number) => /(\d{1,2}):\d\d/.exec((await row(n).textContent())!)![1]!
    // the departure's hour, a day ahead (more than the dashboard's 48 h would not matter here, the day must)
    // (compared again until the last click's answer is in: on a slow machine one in between shows for a moment)
    await expect(async () => expect(await time.textContent()).toContain(`${await hour(0)}:00`)).toPass({ timeout: 10_000 })
    // pointing at a later moment on the chart: the hour its caption names
    const plot = weather.locator('.topic-panel .u-over').first()
    await plot.scrollIntoViewIfNeeded()
    const box = (await plot.boundingBox())!
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 5 })
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 5 })
    const caption = weather.locator('.topic-panel .history-when')
    await expect(caption).toContainText(/\d{1,2}:\d\d/)
    await expect(async () => {
      const pointed = /(\d{1,2}):\d\d/.exec((await caption.textContent())!)![1]!
      expect(pointed).not.toBe(await hour(0))
      expect(await time.textContent()).toContain(` ${pointed}:00`)
    }).toPass({ timeout: 10_000 })
    // a shorter tab picked at the end of the page doesn't move the tabs (UX review U8)
    const history = page.getByRole('tab', { name: 'History' })
    await history.evaluate((el) => {
      for (let box: Element | null = el; box; box = box.parentElement) box.scrollTop = 1e6
    })
    const top = () => history.evaluate((el) => el.getBoundingClientRect().top)
    const before = await top()
    await history.dispatchEvent('click')
    await expect(history).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('.route-weather')).toHaveCount(0)
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1)
  } finally {
    await page.request.delete(`/api/v1/boats/${boatId}/routes/${routeId}`)
  }
})

// Wadden Sea → under the A7 bridge → Grote Lorentzsluis → IJsselmeer; the e2e server reads the test tiles
// (server/test/fixtures/seamap), never the internet
const KORNWERDERZAND = `<gpx version="1.1" creator="Navionics Boating App"><rte><time>1760000300</time>
  <rtept lat="53.079" lon="5.333"/><rtept lat="53.0739" lon="5.3351"/><rtept lat="53.0693" lon="5.3369"/><rtept lat="53.06" lon="5.342"/></rte></gpx>`

test('bridges and locks along a route (0.22): the On the way tab, markers on the map, a pop-up from a row', async ({ page }) => {
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const { boats } = (await (await page.request.get('/api/v1/boats')).json()) as { boats: Array<{ id: string }> }
  const boatId = boats[0]!.id
  const imported = await page.request.post(`/api/v1/boats/${boatId}/routes`, {
    data: KORNWERDERZAND,
    headers: { 'content-type': 'application/octet-stream', origin: new URL(page.url()).origin },
  })
  expect(imported.status()).toBe(201)
  const routeId = ((await imported.json()) as { routes: Array<{ route: { id: string } }> }).routes[0]!.route.id

  await page.goto(`/boats/${boatId}/routes/${routeId}?tab=way`)
  // the worker looks them up after the import; the page asks again while it does
  const tab = page.getByRole('region', { name: 'On the way' })
  const rows = tab.getByRole('listitem')
  await expect(rows).toHaveCount(2, { timeout: 30_000 })
  await expect(rows).toHaveText([/^Kornwerderzand, brug in de A-7Clearance 5\.15 m closed · VHF 18/, /^Grote LorentzsluisLock/])
  await expect(tab.getByText('Without the air height, clearances are not checked.')).toBeVisible()
  await expect(page.locator('.map-way-marker')).toHaveCount(2)

  // a row opens its pop-up on the map and zooms in on it (2026-12-26), a marker only opens its own; Escape closes it
  const showAll = page.getByRole('button', { name: 'Show all' })
  await page.locator('.map-way-marker').first().click()
  await expect(page.locator('.way-popup')).toBeVisible()
  await expect(showAll).toHaveAttribute('aria-pressed', 'true')
  // on a phone the list may have scrolled the map away: the page goes back up to it
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await rows.first().locator('.way-row').click()
  await expect(showAll).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.boat-map')).toBeInViewport({ ratio: 0.99 })
  const popup = page.locator('.way-popup')
  await expect(popup).toContainText('Kornwerderzand, brug in de A-7')
  await expect(popup.getByRole('link')).toHaveCount(0) // no link to OpenStreetMap (owner's wish 2026-12-18)
  await page.keyboard.press('Escape')
  await expect(popup).toHaveCount(0)

  // renamed and removed for the whole boat (owner's decisions 2026-12-18), then restored and named as mapped again
  await tab.getByRole('button', { name: 'Rename or remove: Grote Lorentzsluis' }).click()
  await tab.getByLabel('Name', { exact: true }).fill('Lorentzsluizen')
  await tab.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(rows.nth(1)).toHaveText(/^LorentzsluizenLock/)
  await tab.getByRole('button', { name: 'Rename or remove: Kornwerderzand, brug in de A-7' }).click()
  await tab.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(rows).toHaveCount(1)
  await expect(page.locator('.map-way-marker')).toHaveCount(1)
  await tab.getByRole('button', { name: 'Show', exact: true }).click()
  await tab.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(rows).toHaveCount(2)
  // an empty name: the mapped one again
  await tab.getByRole('button', { name: 'Rename or remove: Lorentzsluizen' }).click()
  await tab.getByLabel('Name', { exact: true }).fill('')
  await tab.getByLabel('Name', { exact: true }).press('Enter')
  await expect(rows.nth(1)).toHaveText(/^Grote LorentzsluisLock/)

  await page.request.delete(`/api/v1/boats/${boatId}/routes/${routeId}`, { headers: { origin: new URL(page.url()).origin } })
})

// the simulator's tide gauges (server/src/sim/fake-weather.ts), never the internet
test('tide gauges on the map (0.36): a symbol, its day, at the departure', async ({ page }) => {
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const { boats } = (await (await page.request.get('/api/v1/boats')).json()) as { boats: Array<{ id: string }> }
  const boatId = boats[0]!.id
  const origin = new URL(page.url()).origin
  const imported = await page.request.post(`/api/v1/boats/${boatId}/routes`, { data: KORNWERDERZAND, headers: { 'content-type': 'application/octet-stream', origin } })
  const routeId = ((await imported.json()) as { routes: Array<{ route: { id: string } }> }).routes[0]!.route.id
  try {
    await page.goto(`/boats/${boatId}/routes/${routeId}`)
    const symbol = page.getByRole('button', { name: /^Kornwerderzand, tide gauge: (rising|falling)$/ })
    await symbol.click()
    const panel = page.getByRole('region', { name: 'Tide at Kornwerderzand' })
    await expect(panel).toContainText('Tide gauge · now')
    await expect(panel).toContainText(/\d m (rising, high|falling, low) water/)
    const { violations } = await new AxeBuilder({ page }).include('.gauge').analyze()
    expect(violations.map((v) => v.id)).toEqual([])
    // pointing at the curve reads it; the next day
    await panel.getByRole('slider').focus()
    await page.keyboard.press('Home')
    await expect(panel.getByRole('slider')).toHaveAttribute('aria-valuenow', '0')
    const asked = page.waitForRequest((r) => r.url().includes('/tides/gauge?'))
    await panel.getByRole('button', { name: 'The next day' }).click()
    await asked
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)

    // at the route's departure
    const depart = new Date(Date.now() + 2 * 86_400_000)
    depart.setHours(12, 0, 0, 0)
    await page.goto(`/boats/${boatId}/routes/${routeId}?plan=1&depart=${encodeURIComponent(depart.toISOString())}`)
    await symbol.click()
    await expect(panel).toContainText(/Tide gauge · \w+ 12:00/)
    await panel.getByRole('button', { name: 'Close' }).click()
    await expect(panel).toHaveCount(0)
  } finally {
    await page.request.delete(`/api/v1/boats/${boatId}/routes/${routeId}`, { headers: { origin } })
  }
})

// the simulator's currents (server/src/sim/fake-weather.ts), never the internet
test('current arrows on the map: turned and filled for the moment, their day, one panel at a time', async ({ page }) => {
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const { boats } = (await (await page.request.get('/api/v1/boats')).json()) as { boats: Array<{ id: string }> }
  const boatId = boats[0]!.id
  const origin = new URL(page.url()).origin
  const headers = { origin }
  // the Vlie, beside its arrows
  const drawn = await page.request.post(`/api/v1/boats/${boatId}/routes/drawn`, { data: { coordinates: [[5.07, 53.38], [5.09, 53.25]] }, headers })
  const body = (await drawn.json()) as { id?: string; route?: { id: string } }
  const routeId = body.id ?? body.route!.id
  const blocked: string[] = []
  page.on('console', (m) => m.text().includes('Content Security Policy') && blocked.push(m.text()))
  try {
    await page.goto(`/boats/${boatId}/routes/${routeId}`)
    const arrows = page.locator('.map-current:not([hidden]):not(.empty)')
    await expect(arrows.first()).toBeVisible()
    await expect(arrows.first()).toHaveAccessibleName(/^Current( \d+\.\d kn to [NESW]{1,2}|: slack water)$/)
    // one stop for the keyboard
    expect(await page.locator('.map-current[tabindex="0"]:not([hidden])').count()).toBe(1)
    await arrows.first().click()
    const panel = page.getByRole('region', { name: 'Current', exact: true })
    await expect(panel).toContainText('Forecast · now')
    const { violations } = await new AxeBuilder({ page }).include('.gauge').analyze()
    expect(violations.map((v) => v.id)).toEqual([])
    await panel.getByRole('slider').focus()
    await page.keyboard.press('Home')
    await expect(panel.getByRole('slider')).toHaveAttribute('aria-valuenow', '0')
    for (let i = 0; i < 3; i++) await panel.getByRole('button', { name: 'The next day' }).click()
    await expect(panel).toContainText('Tide only, without wind')
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    expect(blocked).toEqual([])

    // past the forecast's two days: dashed, by the tide alone
    const depart = new Date(Date.now() + 4 * 86_400_000)
    depart.setHours(12, 0, 0, 0)
    await page.goto(`/boats/${boatId}/routes/${routeId}?plan=1&depart=${encodeURIComponent(depart.toISOString())}`)
    await arrows.first().click()
    await expect(panel).toContainText(/Tide only, without wind · \w+ 12:00/)
  } finally {
    await page.request.delete(`/api/v1/boats/${boatId}/routes/${routeId}`, { headers })
  }
})

// Harlingen's Noorderhaven → just north of Enkhuizen's Buyshaven (test tiles); the route's pins open the harbours
const HARLINGEN_ENKHUIZEN = `<gpx version="1.1" creator="Navionics Boating App"><rte><time>1760000400</time>
  <rtept lat="53.1758" lon="5.417"/><rtept lat="53.17" lon="5.4"/><rtept lat="52.701" lon="5.2866"/></rte></gpx>`

test('harbours at the ends (0.22): first and last in the list, the route pins open their pop-up', async ({ page }) => {
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const { boats } = (await (await page.request.get('/api/v1/boats')).json()) as { boats: Array<{ id: string }> }
  const boatId = boats[0]!.id
  const imported = await page.request.post(`/api/v1/boats/${boatId}/routes`, {
    data: HARLINGEN_ENKHUIZEN,
    headers: { 'content-type': 'application/octet-stream', origin: new URL(page.url()).origin },
  })
  expect(imported.status()).toBe(201)
  const routeId = ((await imported.json()) as { routes: Array<{ route: { id: string } }> }).routes[0]!.route.id
  try {
    await page.goto(`/boats/${boatId}/routes/${routeId}?tab=way`)
    const rows = page.getByRole('region', { name: 'On the way' }).getByRole('listitem')
    await expect(rows.first()).toHaveText(/^Jachthaven De Leeuwenbrug — NoorderhavenMarina · start\D+\d{1,2}:\d\d( [AP]M)?$/, { timeout: 20_000 })
    await expect(rows.last()).toHaveText(/^BuyshavenMarina · destination/)
    // no harbour markers beside the pins (Harlingen's Havenbrug has one): the pins open them
    await expect(page.locator('.map-way-marker[data-kind="anchor"]')).toHaveCount(0)
    await expect(page.locator('.map-way-marker[data-kind="bridge"]')).not.toHaveCount(0)
    const popup = page.locator('.way-popup')
    await page.locator('.map-pin-start.map-pin-link').click()
    await expect(popup).toContainText('Noorderhaven')
    await page.locator('.map-pin-end.map-pin-link').click()
    await expect(popup).toContainText('Buyshaven')
  } finally {
    await page.request.delete(`/api/v1/boats/${boatId}/routes/${routeId}`, { headers: { origin: new URL(page.url()).origin } })
  }
})

// a short line over buoy KZ 6 (test tiles): the map is fitted around it at zoom 14
const OVER_KZ6 = `<gpx version="1.1" creator="Navionics Boating App"><rte><time>1760000500</time>
  <rtept lat="53.0816" lon="5.3358"/><rtept lat="53.0790" lon="5.3359"/></rte></gpx>`

/**
 * Moves the mouse around the map's middle; where the pointer is a hand (over a seamark) it clicks, until the pop-up
 * says `want` (other seamarks lie close by too).
 */
async function clickSeamark(page: import('@playwright/test').Page, want: RegExp) {
  const canvas = page.locator('.maplibregl-canvas')
  const popup = page.locator('.seamark-popup')
  const box = (await canvas.boundingBox())!
  for (let r = 0; r <= 120; r += 4) {
    for (let a = 0; a < (r ? 16 : 1); a++) {
      const x = box.x + box.width / 2 + r * Math.cos((a * Math.PI) / 8)
      const y = box.y + box.height / 2 + r * Math.sin((a * Math.PI) / 8)
      await page.mouse.move(x, y)
      if ((await canvas.evaluate((c) => (c as HTMLElement).style.cursor)) !== 'pointer') continue
      await page.mouse.click(x, y)
      if (want.test((await popup.textContent({ timeout: 1000 }).catch(() => '')) ?? '')) return
      await page.keyboard.press('Escape')
    }
  }
  throw new Error(`no seamark ${want} found around the middle of the map`)
}

test('seamark pop-ups (0.22): a click on a buoy shows its details, on Nautical and on the Sea chart', async ({ page }) => {
  await stubMapHosts(page, { seamapTiles: true })
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const { boats } = (await (await page.request.get('/api/v1/boats')).json()) as { boats: Array<{ id: string }> }
  const boatId = boats[0]!.id
  const imported = await page.request.post(`/api/v1/boats/${boatId}/routes`, {
    data: OVER_KZ6,
    headers: { 'content-type': 'application/octet-stream', origin: new URL(page.url()).origin },
  })
  expect(imported.status()).toBe(201)
  const routeId = ((await imported.json()) as { routes: Array<{ route: { id: string } }> }).routes[0]!.route.id
  try {
    // the History tab: no level line taking the clicks
    await page.goto(`/boats/${boatId}/routes/${routeId}?tab=history`)
    const popup = page.locator('.seamark-popup')
    // Nautical (the default): Seamap's seamarks under OpenSeaMap's pictures
    await expect(page.getByRole('button', { name: 'Map style: Nautical' })).toBeVisible()
    await expect(async () => {
      await clickSeamark(page, /Lateral buoy, port/)
      await expect(popup).toBeVisible({ timeout: 1000 })
    }).toPass({ timeout: 20_000 })
    await expect(popup).toContainText(/KZ [68]/)
    await expect(popup).toContainText('Lateral buoy, port')
    await expect(popup.getByRole('link')).toHaveCount(0)
    // a seamark's click is not the weather at that point
    await expect(page.locator('.map-pick')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)

    // the Sea chart draws the same seamarks itself
    await page.getByRole('button', { name: 'Map style: Nautical' }).click()
    await page.getByRole('button', { name: /^Sea chart/ }).click()
    await expect(page.getByRole('button', { name: 'Map style: Sea chart' })).toBeVisible()
    await expect(async () => {
      await clickSeamark(page, /Lateral buoy, port/)
      await expect(popup).toBeVisible({ timeout: 1000 })
    }).toPass({ timeout: 20_000 })
    await expect(popup).toContainText('Lateral buoy, port')
  } finally {
    await page.request.delete(`/api/v1/boats/${boatId}/routes/${routeId}`, { headers: { origin: new URL(page.url()).origin } })
  }
})
