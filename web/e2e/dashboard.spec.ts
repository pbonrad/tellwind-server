import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { E2E, E2E_PORT, e2eDatabaseUrl } from './data.ts'
import { stubMapHosts } from './map-stub.ts'

const KN = 1852 / 3600
const rad = (deg: number) => (deg * Math.PI) / 180

let apiKey: string
let boatId: string
let boatName: string

let boats = 0

/** A boat of its own for each test and run (desktop, phone) with a fresh API key, created through the admin CLI. */
test.beforeEach(({}, info) => {
  boatId = `urn:mrn:signalk:uuid:${randomUUID()}`
  // a retry runs in a new process, where the count starts again: never reopen the failed attempt's boat
  boatName = `Dash ${info.project.name} ${++boats}${info.retry ? ` retry ${info.retry}` : ''}`
  const out = execFileSync(process.execPath, ['server/src/cli.ts', 'key', 'create', boatId, '--label', 'e2e', '--name', boatName, '--user', E2E.username], {
    cwd: '..',
    env: { ...process.env, DATABASE_URL: e2eDatabaseUrl() },
    encoding: 'utf8',
  })
  apiKey = /tw_[A-Za-z0-9_-]+/.exec(out)![0]
})

/** Recorded values in the upload contract's shapes (schemaVersion 2), over a 60-second interval. */
const lin = (avg: number, max = avg, min = avg) => ({ avg, min, max, n: 60 })
const circ = (mean: number) => ({ mean, spread: 0.01, n: 60 })

/** Records as the plugin uploads them: sailing north out of Kiel at 5 kn, one 1-minute interval each, until now. */
function snapshots(minutes: number, end: Date, sog = 5) {
  return Array.from({ length: minutes }, (_, i) => {
    const ts = new Date(end.getTime() - (minutes - 1 - i) * 60_000)
    ts.setUTCSeconds(0, 0)
    return {
      ts: ts.toISOString(),
      intervalSeconds: 60,
      samples: 60,
      values: {
        'navigation.position': { latitude: 54.33 + i * 0.0014, longitude: 10.15 },
        'navigation.speedOverGround': lin(sog * KN, (sog + 0.6) * KN),
        'navigation.courseOverGroundTrue': circ(rad(0)),
        'navigation.headingTrue': circ(rad(2)),
        'environment.wind.angleApparent': circ(rad(-40)),
        'environment.wind.speedApparent': lin(14 * KN, 17 * KN),
        'environment.wind.speedTrue': lin(11 * KN, 15.7 * KN, 8 * KN),
        'environment.wind.directionTrue': circ(rad(320)),
        'environment.depth.belowSurface': lin(9.4, 9.6, 9.2),
        'electrical.batteries.house.capacity.stateOfCharge': lin(0.81),
      },
    }
  })
}

async function upload(page: Page, records: unknown[]) {
  const res = await page.request.post(`http://127.0.0.1:${E2E_PORT}/api/v1/ingest`, {
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    data: { schemaVersion: 2, boatId, sentAt: new Date().toISOString(), records },
  })
  expect(res.status()).toBe(200)
}

/** Logs in and opens this run's boat. */
async function openDashboard(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const { boats } = (await (await page.request.get('/api/v1/boats')).json()) as { boats: Array<{ id: string; name: string }> }
  await page.goto(`/boats/${boats.find((b) => b.name === boatName)!.id}`)
  await expect(page.getByRole('heading', { name: boatName, level: 1 })).toBeVisible()
}

test('live dashboard: map, status, instruments; new uploads appear without reloading', async ({ page }) => {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => /Content.Security.Policy|Refused to/i.test(m.text()) && problems.push(m.text()))
  await stubMapHosts(page)

  // 20 minutes under way, ending a minute ago
  const now = new Date()
  await upload(page, snapshots(20, new Date(now.getTime() - 60_000)))
  await openDashboard(page)

  // the header's dot: the boat is sending data
  await expect(page.getByRole('banner').getByText(/^Sending data · last upload/)).toBeAttached()
  await expect(page.getByText('Sailing', { exact: true })).toBeVisible({ timeout: 15_000 }) // tracks are built in the background
  const instruments = page.getByRole('region', { name: 'Instruments', exact: true })
  await expect(instruments).toContainText('5.0')
  await expect(instruments).toContainText('002°')
  await expect(instruments.getByRole('img', { name: 'Apparent wind 40° port, 14.0 kn' })).toBeVisible()
  await expect(instruments).toContainText('9.4 m') // depth beside the dial
  await expect(page.getByRole('region', { name: 'Current track' })).toContainText(/min · .* nm/)

  // the Boat tab, as on the track page (0.28): the track's speed drawn on a canvas
  await page.getByRole('tab', { name: 'Boat', exact: true }).click()
  const speed = page.getByRole('img', { name: /^Speed: SOG average 5\.0 kn/ })
  await expect(speed).toBeVisible()
  await expect(speed.locator('canvas')).toHaveCount(1)
  // without a destination the Passage tab has the track's weather alone
  await page.getByRole('tab', { name: 'Passage' }).click()
  await expect(page.getByRole('button', { name: 'Ahead' })).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Start and end' })).toContainText('From')

  await page.getByRole('tab', { name: 'Instruments' }).click()

  // the map really runs: canvas, boat marker, start pin
  await expect(page.locator('.boat-map-canvas canvas')).toBeVisible()
  await expect(page.getByRole('img', { name: 'Boat' })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Start' })).toBeVisible()

  // map modes: whole track first; zooming turns "Show all" off (and doesn't follow); "Follow boat"
  // keeps following while zooming; dragging stops it; the buttons go back
  const showAll = page.getByRole('button', { name: 'Show all' })
  const follow = page.getByRole('button', { name: 'Follow boat' })
  await expect(showAll).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect(showAll).toHaveAttribute('aria-pressed', 'false')
  await expect(follow).toHaveAttribute('aria-pressed', 'false')
  await follow.click()
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect(follow).toHaveAttribute('aria-pressed', 'true')
  const box = (await page.locator('.boat-map-canvas').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2 + 80, { steps: 8 })
  await page.mouse.up()
  await expect(follow).toHaveAttribute('aria-pressed', 'false')
  await follow.click()
  await expect(follow).toHaveAttribute('aria-pressed', 'true')
  // the boat is back in the middle of the map
  await expect(async () => {
    const boat = (await page.getByRole('img', { name: 'Boat' }).boundingBox())!
    expect(Math.abs(boat.x + boat.width / 2 - (box.x + box.width / 2))).toBeLessThan(6)
    expect(Math.abs(boat.y + boat.height / 2 - (box.y + box.height / 2))).toBeLessThan(6)
  }).toPass({ timeout: 3_000 })

  // map style: nautical by default; standard loads OpenFreeMap's Liberty style and is remembered
  await expect(page.getByRole('button', { name: 'Map style: Nautical' })).toBeVisible()
  await page.getByRole('button', { name: 'Map style: Nautical' }).click()
  const liberty = page.waitForRequest((r) => r.url().endsWith('/styles/liberty'))
  await page.getByRole('button', { name: /^Standard/ }).click()
  await liberty
  await expect(page.getByRole('button', { name: 'Map style: Standard' })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Boat' })).toBeVisible() // our layers survive the switch
  await page.reload()
  await expect(page.getByRole('button', { name: 'Map style: Standard' })).toBeVisible()
  await page.getByRole('button', { name: 'Map style: Standard' }).click()
  await page.getByRole('button', { name: /^Nautical/ }).click()
  await expect(page.getByRole('button', { name: 'Map style: Nautical' })).toBeVisible()
  await page.getByRole('button', { name: 'Follow boat' }).click() // back to following for the update below
  await expect(follow).toHaveAttribute('aria-pressed', 'true')

  // a new snapshot arrives: the page updates by itself
  await upload(page, [{ ...snapshots(1, now, 7.3)[0]!, values: { ...snapshots(1, now, 7.3)[0]!.values, 'navigation.position': { latitude: 54.36, longitude: 10.15 } } }])
  await expect(instruments).toContainText('7.3', { timeout: 10_000 })
  // still following: the map moved with the boat
  await expect(follow).toHaveAttribute('aria-pressed', 'true')
  await expect(async () => {
    const boat = (await page.getByRole('img', { name: 'Boat' }).boundingBox())!
    expect(Math.abs(boat.x + boat.width / 2 - (box.x + box.width / 2))).toBeLessThan(6)
    expect(Math.abs(boat.y + boat.height / 2 - (box.y + box.height / 2))).toBeLessThan(6)
  }).toPass({ timeout: 3_000 })

  expect(problems).toEqual([])
})

/** Kiel out to the north along the boat's track, then on to the Danish islands. */
const ROUTE = `<gpx version="1.1" creator="e2e"><rte><name>Kiel - Marstal</name>
  <rtept lat="54.33" lon="10.15"/><rtept lat="54.45" lon="10.15"/><rtept lat="54.85" lon="10.52"/></rte></gpx>`

/** Imports the route; the boat sails to its end from now on. */
async function destination(page: Page) {
  const id = /\/boats\/([^/?]+)/.exec(page.url())![1]!
  const api = `/api/v1/boats/${id}`
  const res = await page.request.post(`${api}/routes`, { headers: { 'Content-Type': 'application/gpx+xml' }, data: ROUTE })
  expect(res.ok(), await res.text()).toBe(true)
  const { routes } = (await (await page.request.get(`${api}/routes`)).json()) as { routes: Array<{ id: string }> }
  const set = await page.request.put(`${api}/destination`, { data: { routeId: routes[0]!.id, reverse: false } })
  expect(set.status(), await set.text()).toBe(204)
}

test('the way ahead (0.28): weather to the destination, So far, and the borders still to cross', async ({ page }) => {
  await stubMapHosts(page)
  await upload(page, snapshots(20, new Date(Date.now() - 60_000)))
  await openDashboard(page)
  await expect(page.getByText('Sailing', { exact: true })).toBeVisible({ timeout: 15_000 })
  await destination(page)

  // the level beside the ETA opens the way ahead
  await page.getByRole('button', { name: /^Weather ahead: ?Level/ }).click({ timeout: 15_000 })
  await expect(page.getByRole('tab', { name: 'Passage' })).toHaveAttribute('aria-selected', 'true')
  const ahead = page.getByRole('region', { name: 'Weather ahead' })
  await expect(ahead.getByText(/^Level \d/)).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'So far' }).click()
  await expect(ahead).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Weather on the way' })).toBeVisible({ timeout: 15_000 })

  await page.getByRole('button', { name: 'On the way' }).click({ timeout: 15_000 }) // the worker looks for borders
  await expect(page.getByRole('tabpanel')).toContainText('Germany')
  await expect(page.getByRole('tabpanel')).toContainText('Denmark')
  await expect(page.getByRole('tabpanel')).toContainText(/nm ?about .*\d:\d\d/)
})

test('another destination under way: back where the boat came from, then a spot on the map, kept as a route', async ({ page }) => {
  await stubMapHosts(page)
  await upload(page, snapshots(20, new Date(Date.now() - 60_000)))
  await openDashboard(page)
  await expect(page.getByText('Sailing', { exact: true })).toBeVisible({ timeout: 15_000 })
  await destination(page)
  const api = `/api/v1/boats/${/\/boats\/([^/?]+)/.exec(page.url())![1]!}`
  const get = async (path: string) => (await page.request.get(`${api}${path}`)).json()
  const now = async () => ((await get('/dashboard')) as { destination: { routeId: string; reverse: boolean } | null }).destination
  const before = (await now())!
  const change = page.getByRole('button', { name: 'Change destination' })

  // turning back: the saved route the other way, nothing new is saved
  await change.click({ timeout: 15_000 })
  const places = page.getByRole('listbox').getByRole('option')
  await expect(places).toHaveCount(2)
  await expect(places.first()).toContainText('Current')
  await places.nth(1).click()
  const compare = page.getByRole('table', { name: 'The new destination and the one now' })
  await expect(compare.getByRole('row')).toHaveCount(2)
  await expect(compare.getByRole('row').first()).toContainText(/nm.*ETA/, { timeout: 15_000 })
  await page.getByRole('button', { name: /^Sail (to|here)/ }).click()
  await expect(change).toBeVisible({ timeout: 15_000 })
  expect(await now()).toMatchObject({ routeId: before.routeId, reverse: true })

  // anywhere on the map: a route of its own, in no list until it is kept
  await change.click()
  await page.getByRole('link', { name: 'Pick on the map' }).click()
  const sail = page.getByRole('button', { name: /^Sail (to|here)/ })
  await expect(sail).toBeDisabled()
  const canvas = page.locator('.boat-map-canvas canvas')
  await expect(canvas).toBeVisible()
  await page.waitForTimeout(500) // the map's size and its first fit
  const box = (await canvas.boundingBox())!
  await canvas.click({ position: { x: box.width * 0.7, y: box.height * 0.3 } })
  await sail.click({ timeout: 15_000 })
  await expect(change).toBeVisible({ timeout: 15_000 })
  const made = (await now())!
  expect(made.routeId).not.toBe(before.routeId)
  const listed = async () => ((await get('/routes')) as { routes: Array<{ id: string }> }).routes.map((r) => r.id)
  expect(await listed()).toEqual([before.routeId])
  await page.locator('.route-name-link').first().click()
  await page.getByRole('button', { name: 'Keep route' }).click({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Keep route' })).toHaveCount(0)
  expect((await listed()).sort()).toEqual([before.routeId, made.routeId].sort())
})

test('moored with a next destination (0.28): the next passage, and on to its route page', async ({ page }) => {
  await stubMapHosts(page)
  const still = snapshots(30, new Date(Date.now() - 60_000), 0).map((r) => ({ ...r, values: { ...r.values, 'navigation.position': { latitude: 54.33, longitude: 10.15 } } }))
  await upload(page, still)
  await openDashboard(page)
  await expect(page.getByText('Moored', { exact: true })).toBeVisible({ timeout: 15_000 })
  await destination(page)
  await page.getByRole('button', { name: /^Leaving now: ?Level/ }).click({ timeout: 15_000 })
  const card = page.getByRole('region', { name: 'Next passage' })
  await expect(card).toContainText('Leaving now', { timeout: 15_000 })
  await expect(card).toContainText('Best window')
  await card.getByRole('link', { name: 'Plan departure' }).click()
  await expect(page).toHaveURL(/\/routes\/\d+\?/)
  // the best departures unfolded, to compare them
  await expect(page.getByRole('button', { name: 'Best departures' })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('group', { name: 'Every departure hour, coloured by level' })).toBeVisible({ timeout: 15_000 })
})

test('moored: the next destination picked on the map is an ordinary route', async ({ page }) => {
  await stubMapHosts(page)
  const still = snapshots(30, new Date(Date.now() - 60_000), 0).map((r) => ({ ...r, values: { ...r.values, 'navigation.position': { latitude: 54.33, longitude: 10.15 } } }))
  await upload(page, still)
  await openDashboard(page)
  await expect(page.getByText('Moored', { exact: true })).toBeVisible({ timeout: 15_000 })
  const api = `/api/v1/boats/${/\/boats\/([^/?]+)/.exec(page.url())![1]!}`
  await page.getByRole('button', { name: 'Set next destination' }).click({ timeout: 15_000 })
  await page.getByRole('link', { name: 'Pick on the map' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Set next destination')
  const canvas = page.locator('.boat-map-canvas canvas')
  await expect(canvas).toBeVisible()
  await page.waitForTimeout(500) // the map's size and its first fit
  const box = (await canvas.boundingBox())!
  await canvas.click({ position: { x: box.width * 0.7, y: box.height * 0.3 } })
  const compare = page.getByRole('table', { name: 'The new destination and the one now' })
  await expect(compare).toContainText('nm')
  await expect(compare).not.toContainText('ETA')
  await page.getByRole('button', { name: /^Sail (to|here)/ }).click({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Change destination' })).toBeVisible({ timeout: 15_000 })
  const { destination: set } = (await (await page.request.get(`${api}/dashboard`)).json()) as { destination: { routeId: string } }
  const { routes } = (await (await page.request.get(`${api}/routes`)).json()) as { routes: Array<{ id: string }> }
  expect(routes.map((r) => r.id)).toContain(set.routeId)
})

test('"Mark as moored" switches to mooring mode; "Under way again" back', async ({ page }) => {
  await stubMapHosts(page)
  // under way for 20 minutes until a minute ago: detection still has the boat sailing
  await upload(page, snapshots(20, new Date(Date.now() - 60_000)))
  await openDashboard(page)
  await expect(page.getByText('Sailing', { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('region', { name: 'Current track' })).toBeVisible()

  await page.getByRole('button', { name: 'Mark as moored' }).click()
  const dialog = page.getByRole('dialog', { name: 'Mark the boat as moored?' })
  await dialog.getByRole('button', { name: 'Mark as moored' }).click()
  await expect(dialog).toBeHidden()

  // where it lies, the weather and forecast there; no track; tabs Instruments / Weather, Weather open first (0.17)
  const where = page.getByRole('region', { name: 'Moored at' })
  await expect(where).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText('Moored', { exact: true })).toBeVisible()
  await expect(page.getByRole('tab')).toHaveText(['Instruments', 'Weather'])
  await expect(page.getByRole('tab', { name: 'Weather', selected: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Forecast' })).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('img', { name: 'Boat' })).toBeVisible()
  // the boat alone on the map: one button centres it
  await expect(page.getByRole('button', { name: 'Centre boat' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Follow boat' })).toHaveCount(0)
  // looking around (dragging) leaves the centre ...
  const canvas = page.locator('.boat-map-canvas canvas')
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 40, { steps: 5 })
  await page.mouse.up()
  await expect(page.getByRole('button', { name: 'Centre boat' })).toHaveAttribute('aria-pressed', 'false')

  // ... but under way again the map shows the whole track
  await where.getByRole('button', { name: 'Under way again' }).click()
  await expect(page.getByRole('region', { name: 'Current track' })).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText('Sailing', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Show all' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: 'Follow boat' })).toBeVisible()
})

test('a click on the map shows the weather there, "More" the whole card; never on share pages', async ({ page, browser, baseURL }, info) => {
  await stubMapHosts(page)
  await upload(page, snapshots(20, new Date(Date.now() - 60_000)))
  await openDashboard(page)
  await expect(page.getByText('Sailing', { exact: true })).toBeVisible({ timeout: 15_000 })

  const canvas = page.locator('.boat-map-canvas canvas')
  const box = (await canvas.boundingBox())!
  // away from the boat, the track and the map's buttons
  const at = { x: box.width * 0.25, y: box.height * 0.55 }
  await canvas.click({ position: at })
  const pick = page.getByRole('region', { name: 'Weather at the picked point' })
  await expect(pick).toBeVisible({ timeout: 10_000 })
  await expect(pick.getByText(/from the boat$/)).toBeVisible()
  await expect(pick.getByText('Wind')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('img', { name: 'Picked point' })).toBeVisible()
  // phones: a sheet along the map's bottom instead of a popup beside the point
  await expect(page.locator(info.project.name === 'phone' ? '.pick-sheet' : '.pick-popup')).toHaveCount(1)

  await pick.getByRole('button', { name: 'Forecast', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: /^Weather at / })
  await expect(dialog.getByText('Feels like')).toBeVisible({ timeout: 10_000 })
  await expect(dialog.getByRole('region', { name: 'Forecast' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(pick).toBeVisible() // Escape closed the dialog only
  await page.keyboard.press('Escape')
  await expect(pick).toBeHidden()
  await expect(page.getByRole('img', { name: 'Picked point' })).toHaveCount(0)

  // the owner sets the home harbour there; once set, the popup no longer offers it
  await canvas.click({ position: at })
  await pick.getByRole('button', { name: 'Set as home harbour' }).click()
  const confirm = page.getByRole('dialog', { name: 'Set the home harbour here?' })
  await confirm.getByRole('button', { name: 'Set home harbour' }).click()
  await expect(confirm).toBeHidden()
  await expect(pick.getByRole('button', { name: /home harbour/ })).toHaveCount(0, { timeout: 10_000 })
  const { boats } = (await (await page.request.get('/api/v1/boats')).json()) as { boats: Array<{ name: string; home: unknown }> }
  expect(boats.find((b) => b.name === boatName)!.home).not.toBeNull()
  await page.keyboard.press('Escape')
  await canvas.click({ position: at })
  await expect(pick.getByRole('button', { name: 'Forecast', exact: true })).toBeVisible()
  await expect(pick.getByRole('button', { name: /home harbour/ })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // a visitor of the track's share link: the map takes no clicks
  const { track } = (await (await page.request.get(`/api/v1${new URL(page.url()).pathname}/dashboard`)).json()) as { track: { id: string } }
  const res = await page.request.post(`/api/v1${new URL(page.url()).pathname}/tracks/${track.id}/shares`, { data: {} })
  expect(res.status()).toBe(201)
  const { token } = (await res.json()) as { token: string }
  const context = await browser.newContext({ viewport: page.viewportSize()! })
  const visitor = await context.newPage()
  await stubMapHosts(visitor)
  await visitor.goto(`${baseURL}/share/${token}`)
  await visitor.getByRole('heading', { level: 1 }).waitFor()
  const shared = visitor.locator('.boat-map-canvas canvas')
  await shared.click({ position: { x: (await shared.boundingBox())!.width * 0.25, y: (await shared.boundingBox())!.height * 0.55 } })
  await visitor.waitForTimeout(800)
  await expect(visitor.getByRole('region', { name: 'Weather at the picked point' })).toHaveCount(0)
  await context.close()
})

test('live on board: the mark, the values of this second and a ship that opens', async ({ page, context }) => {
  await stubMapHosts(page)
  await context.addCookies([{ name: 'tellwind_on_board', value: encodeURIComponent('https://boat.test:3443'), url: `http://127.0.0.1:${E2E_PORT}` }])
  // stands in for the boat's Signal K: a ship at anchor half a mile to the east
  await page.routeWebSocket('wss://boat.test:3443/**', (ws) => {
    const say = (context: string, values: Record<string, unknown>) =>
      ws.send(JSON.stringify({ context, updates: [{ timestamp: new Date().toISOString(), values: Object.entries(values).map(([path, value]) => ({ path, value })) }] }))
    ws.send(JSON.stringify({ self: `vessels.${boatId}`, version: '2.38.0' }))
    const timer = setInterval(() => {
      say('vessels.self', { 'navigation.position': { latitude: 54.345, longitude: 10.15 }, 'navigation.speedThroughWater': 7.7 * KN })
      say('vessels.urn:mrn:imo:mmsi:200000001', { '': { name: 'TEST FERRY' }, 'navigation.position': { latitude: 54.345, longitude: 10.1643 }, 'navigation.speedOverGround': 0, 'navigation.state': 'anchored' })
    }, 1000)
    ws.onClose(() => clearInterval(timer))
  })
  await upload(page, snapshots(12, new Date()))
  await openDashboard(page)
  await expect(page.getByText('On board · live')).toBeVisible()
  await expect(page.locator('.instruments')).toContainText('7.7')
  await page.getByRole('button', { name: 'Follow boat' }).click()
  await page.waitForTimeout(1000)
  const canvas = page.locator('canvas.maplibregl-canvas')
  const box = (await canvas.boundingBox())!
  const openShip = async () => {
    for (let x = box.width / 2 + 24; x < box.width; x += 8) {
      await page.mouse.move(box.x + x, box.y + box.height / 2)
      if (await canvas.evaluate((el) => (el as HTMLElement).style.cursor === 'pointer')) return page.mouse.click(box.x + x, box.y + box.height / 2).then(() => true)
    }
    return false
  }
  expect(await openShip()).toBe(true)
  await expect(page.getByRole('group', { name: 'Ship' })).toContainText(/TEST FERRY.*0\.50 nm away.*At anchor/s)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Ships', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Ships', exact: true })).toHaveAttribute('aria-pressed', 'false')
  expect(await openShip()).toBe(false)
  // no internet, the boat still live: no banner (the page without the mark shows it)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    window.dispatchEvent(new Event('offline'))
  })
  await expect(page.locator('.connection-banner')).toHaveCount(1)
  await expect(page.locator('.connection-banner')).toBeHidden()
})
