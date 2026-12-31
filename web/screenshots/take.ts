/**
 * Screenshots for the documentation (docs/screenshots/), made from simulator data only: never
 * from a real boat or the dev database.
 *
 *   npm run build && npm run screenshots [-- course …]   # only those whose name starts so
 *
 * Starts its own server (port 3400, database `tellwind_screenshots` next to the test databases,
 * simulated weather), uploads a week round Funen (the boat back at its berth in Svendborg: mooring mode), then
 * sails the Demo Boat live towards Nyborg and photographs the app while it is under way. Needs `npm run db:up` and a browser
 * (`npx playwright install chromium`, or PLAYWRIGHT_CHANNEL=chrome).
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, devices, type BrowserContextOptions, type Page } from '@playwright/test'
import pg from 'pg'

const ROOT = resolve(import.meta.dirname, '../..')
const OUT = join(ROOT, 'docs/screenshots')
const PORT = 3400
const BASE = `http://127.0.0.1:${PORT}`
const ONLY = process.argv.slice(2)
/** `-- live-`: the close-ups of the website's first screen, on another passage than all the others (so in a run of their own). */
const CLOSE_UPS = ONLY.length > 0 && ONLY.every((o) => o.startsWith('live-'))
const USER = { name: 'skipper', password: 'screenshots-only-123' }

const dbUrl = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://tellwind:tellwind@127.0.0.1:5432/tellwind_test')
dbUrl.pathname = '/tellwind_screenshots'
const env: Record<string, string | undefined> = { ...process.env, DATABASE_URL: dbUrl.toString(), PORT: String(PORT), HOST: '127.0.0.1', LOG_LEVEL: 'warn' }
delete env.OPENWEATHERMAP_API_KEY // simulated weather, never real calls

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const node = (args: string[], input?: string) =>
  execFileSync(process.execPath, args, { cwd: ROOT, env, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'inherit'] })

async function freshDatabase() {
  const admin = new URL(dbUrl)
  admin.pathname = '/postgres'
  const c = new pg.Client({ connectionString: admin.toString() })
  await c.connect()
  await c.query('DROP DATABASE IF EXISTS tellwind_screenshots WITH (FORCE)')
  await c.query('CREATE DATABASE tellwind_screenshots')
  await c.end()
  node(['server/src/migrate-cli.ts'])
  node(['server/src/cli.ts', 'user', 'set-password', USER.name], USER.password)
}

async function waitFor(url: string, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // not up yet
    }
    await sleep(500)
  }
  throw new Error(`${url} did not come up`)
}

async function open(page: Page, path = '/') {
  await page.goto(`${BASE}/login`)
  await page.getByLabel('Username').fill(USER.name)
  await page.getByLabel('Password').fill(USER.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  if (path !== '/') await page.goto(BASE + path)
  await page.locator('.boat-icon').waitFor() // the app is up with its boat (online dot in the header)
  await page.waitForTimeout(3500) // map tiles and fonts
}

/** The Read API as the owner (trips and a share link for the pictures). */
async function ownerApi() {
  const res = await fetch(`${BASE}/api/v1/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ username: USER.name, password: USER.password }),
  })
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!
  return async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await fetch(`${BASE}/api/v1${path}`, {
      method,
      headers: { cookie, origin: BASE, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`)
    return (r.status === 204 ? undefined : await r.json()) as T
  }
}

type Track = { start: { ts: string }; end: { ts: string } }

/** A trip of last week's sail round Funen, and today's day sail shared with a link. */
async function tripsAndShare(): Promise<{ boatId: string; weekTripId: string; sharePath: string }> {
  const call = await ownerApi()
  const { boats } = await call<{ boats: Array<{ id: string }> }>('GET', '/boats')
  const boatId = boats[0]!.id
  const now = Date.now()
  const { tracks } = await call<{ tracks: Track[] }>(
    'GET',
    `/boats/${boatId}/tracks?from=${new Date(now - 30 * 864e5).toISOString()}&to=${new Date(now + 864e5).toISOString()}`,
  )
  // the week ended yesterday, today's track is under way
  const week = tracks.filter((t) => t.end.ts < new Date(now).toISOString().slice(0, 10))
  const first = Math.min(...week.map((t) => Date.parse(t.start.ts)))
  const last = Math.max(...week.map((t) => Date.parse(t.end.ts)))
  const day = (ms: number, end = false) => {
    const d = new Date(ms)
    d.setHours(end ? 23 : 0, end ? 59 : 0, 0, 0)
    return d.toISOString()
  }
  const weekTrip = await call<{ id: string }>('POST', `/boats/${boatId}/trips`, {
    title: 'Round Funen',
    description: 'Once round the island in seven days: up the Great Belt, west along the north coast and home between the islands.',
    start: day(first),
    end: day(last, true),
  })
  const today = await call<{ id: string }>('POST', `/boats/${boatId}/trips`, {
    title: 'Day sail to Nyborg',
    description: '',
    start: day(now),
    end: day(now + 6 * 3600_000, true), // taken in the evening, the sail goes on past midnight
  })
  const share = await call<{ url: string }>('POST', `/boats/${boatId}/trips/${today.id}/shares`, { expiresAt: null, trackDetails: true })
  return { boatId, weekTripId: weekTrip.id, sharePath: new URL(share.url).pathname }
}

/**
 * The Demo Boat's details and its home harbour: the simulator's Svendborg berth, where the week and
 * today's sail start (house pins on the maps). Set directly: the app takes the position from the
 * boat while it lies there, and the boat is out sailing by now.
 */
async function boatDetails(boatId: string) {
  const call = await ownerApi()
  await call('PATCH', `/boats/${boatId}/details`, { model: 'Hallberg-Rassy 31', yearBuilt: 1985, homePort: 'Svendborg', length: 9.4, beam: 3.18, draft: 1.5 })
  const c = new pg.Client({ connectionString: env.DATABASE_URL })
  await c.connect()
  await c.query('UPDATE boats SET home_position = ST_MakePoint($2, $3)::geography, home_set_at = now() WHERE id = $1', [boatId, 10.617, 55.0565])
  await c.end()
}

/**
 * What the boat last said of its course, changed: the simulator has no pilot and no plotter (docs/autopilot.md shows
 * what the dashboard says of them). `change` gets the report and returns the new one.
 */
async function reportCourse(change: (report: Record<string, unknown>) => Record<string, unknown>) {
  const c = new pg.Client({ connectionString: env.DATABASE_URL })
  await c.connect()
  const { rows } = await c.query<{ report: Record<string, unknown> }>('SELECT report FROM boat_course')
  await c.query('UPDATE boat_course SET report = $1, reported_at = now(), seen_at = now(), command = NULL, result = NULL', [JSON.stringify(change(rows[0]!.report))])
  await c.end()
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  await freshDatabase()
  const procs: ChildProcess[] = []
  const server = spawn(process.execPath, ['server/src/main.ts'], {
    cwd: ROOT,
    // bridges and locks (0.22) and depths (0.33) from the test tiles: the screenshots never depend on the internet
    env: { ...env, SIMULATED_WEATHER: 'true', REGISTERS_ENABLED: 'false', SHIP_ROUTES_ENABLED: 'false', SOUNDINGS_ENABLED: 'false', SEAMAP_TILES_URL: pathToFileURL(join(ROOT, 'server/test/fixtures/seamap')).href, SEASCAPE_TILES_URL: pathToFileURL(join(ROOT, 'server/test/fixtures/seascape')).href },
    stdio: 'inherit',
  })
  procs.push(server)
  try {
    await waitFor(`${BASE}/readyz`)
    // the week until yesterday (tracks, place names), then sail now
    node(['server/src/sim/cli.ts', 'funen', '--url', BASE])
    await sleep(6000) // tracks and place names
    const boatId = (await (await ownerApi())<{ boats: Array<{ id: string }> }>('GET', '/boats')).boats[0]!.id
    await boatDetails(boatId)

    const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {})
    let ahead: { at: number; body: string } | null = null
    const shot = async (
      name: string,
      context: BrowserContextOptions,
      act: (page: Page) => Promise<void> = async () => {},
      fullPage = false,
      visitor = false,
      /** Only this part of the page, with a little room around it, or exactly this piece of it. */
      part?: string | ((page: Page) => Promise<{ x: number; y: number; width: number; height: number }>),
    ) => {
      if (ONLY.length && !ONLY.some((o) => name.startsWith(o))) return
      if (name.startsWith('live-') && !CLOSE_UPS) return // `npm run screenshots -- live-`
      const ctx = await browser.newContext(context)
      // the boat sails 40 times as fast, so the dashboard asks for the way ahead with every fix, once a second: a few
      // pictures used up the server's 30 a minute and the next ones had no level. One answer lasts 5 s (5 min sailed)
      await ctx.route(/\/destination\/weather/, async (route) => {
        if (!ahead || Date.now() - ahead.at > 5000) {
          const res = await route.fetch()
          if (!res.ok()) return route.fulfill({ response: res })
          ahead = { at: Date.now(), body: await res.text() }
        }
        await route.fulfill({ contentType: 'application/json', body: ahead.body })
      })
      const page = await ctx.newPage()
      if (!visitor) await open(page)
      await act(page)
      const box = typeof part === 'string' ? await page.locator(part).boundingBox() : null
      const clip = typeof part === 'function' ? { clip: await part(page) } : box ? { clip: { x: box.x - 16, y: box.y - 12, width: box.width + 32, height: box.height + 24 } } : {}
      await page.screenshot({ path: join(OUT, `${name}.png`), fullPage, ...clip })
      await ctx.close()
      console.log(`  docs/screenshots/${name}.png`)
    }
    const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }
    const phone: BrowserContextOptions = { ...devices['iPhone 13'], deviceScaleFactor: 2 }

    // back at the home berth since last evening: mooring mode, before today's sail
    await shot('mooring-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('region', { name: 'Forecast' }).waitFor()
      await page.waitForTimeout(1000)
    })

    const live = spawn(
      process.execPath,
      ['server/src/sim/cli.ts', 'live', '--url', BASE, ...(CLOSE_UPS ? ['--route', 'marstal-sonderborg', '--speed', '120'] : ['--route', 'svendborg-nyborg', '--speed', '40'])],
      { cwd: ROOT, env, stdio: 'ignore' },
    )
    procs.push(live)
    await sleep(CLOSE_UPS ? 55_000 : 82_000) // under way for a while: a track, weather, history; at this speed it is still sailing for the last picture
    const { weekTripId, sharePath } = await tripsAndShare()

    // the course on the instruments (docs/autopilot.md): on the way out, before the turning point
    const near: BrowserContextOptions = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5, colorScheme: 'light' }
    const instruments = async (page: Page) => {
      await page.getByRole('tab', { name: 'Instruments' }).click()
      await page.locator('.course-on-board').scrollIntoViewIfNeeded()
      await page.waitForTimeout(500)
    }
    await shot('course-desktop-light', near, async (page) => {
      await instruments(page)
      await page.getByRole('button', { name: 'Follow boat' }).click()
      await page.waitForTimeout(3500)
    })
    const course = (name: string, act = instruments, part = '.course-on-board') => shot(name, { ...near, deviceScaleFactor: 2 }, act, false, false, part)
    await course('course-active-light')
    let following: Record<string, unknown> = {}
    await reportCourse((r) => (following = r))
    await shot('dashboard-desktop-light', { ...desktop, colorScheme: 'light' })
    await shot('dashboard-desktop-dark', { ...desktop, colorScheme: 'dark' })
    // close-ups for the website's first screen (site/): the boat and its track on the map (the same in light and dark), and
    // the wind instrument
    const piece = (selector: string) => async (page: Page) => (await page.locator(selector).first().boundingBox())!
    await shot('live-map', { ...near, deviceScaleFactor: 2 }, async (page) => {
      await page.getByRole('button', { name: 'Follow boat' }).click()
      await page.waitForTimeout(3500)
    }, false, false, async (page) => {
      const map = (await page.locator('.maplibregl-canvas').first().boundingBox())! // the boat is in its centre
      return { x: map.x + map.width / 2 - 250, y: map.y + map.height / 2 - 230, width: 500, height: 520 }
    })
    for (const colorScheme of ['light', 'dark'] as const)
      await shot(`live-dial-${colorScheme}`, { ...near, deviceScaleFactor: 2, colorScheme }, instruments, false, false, piece('.instruments'))
    await shot('ahead-desktop-dark', { ...desktop, colorScheme: 'dark' }, async (page) => {
      await page.getByRole('tab', { name: 'Passage' }).click()
      await page.getByRole('region', { name: 'Weather ahead' }).waitFor()
      await page.waitForTimeout(1500)
    })
    // under way: the Weather tab (now, waves, forecast) and the wind over the map
    await shot('weather-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('tab', { name: 'Weather' }).click()
      await page.getByRole('region', { name: 'Forecast' }).waitFor()
      await page.locator('.map-wind-toggle').click() // the forecast has a Wind button too
      await page.getByRole('slider').waitFor()
      await page.waitForTimeout(2500)
      // the map moves with every fix, about once a second at 40 times the speed, and clears the wind each time:
      // wait for a moment when it is drawn
      await page.waitForFunction(() => {
        const c = document.querySelector<HTMLCanvasElement>('.wind-canvas')
        const pixels = c?.getContext('2d')?.getImageData(0, 0, c.width, c.height).data
        let drawn = 0
        for (let i = 3; pixels && i < pixels.length; i += 4) if (pixels[i]! > 40) drawn++
        return drawn > 20_000
      })
    })
    await shot('standard-map-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('button', { name: /^Map style/ }).click()
      await page.getByRole('button', { name: /^Standard/ }).click()
      await page.waitForTimeout(3500)
    })
    await shot('tracks-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('link', { name: 'Tracks' }).first().click()
      await page.locator('a.track-card').nth(4).waitFor()
      // every finished track in view with its level (0.20): the worker rates them a few at a time
      const rated = () =>
        page.evaluate(() => {
          const cards = [...document.querySelectorAll('a.track-card')].slice(0, 6)
          return cards.every((c) => c.querySelector('.badge-live') || c.querySelector('.level-badge'))
        })
      for (let i = 0; i < 30 && !(await rated()); i++) {
        await page.waitForTimeout(2000)
        await page.reload()
        await page.locator('a.track-card').nth(4).waitFor()
      }
      // map thumbnails are drawn one after another: wait for those in view
      await page.locator('.track-thumb img').nth(4).waitFor({ timeout: 60_000 })
      await page.waitForTimeout(800)
    })
    // planned routes (0.15): the simulator's routes, each with a small map
    await shot('routes-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('link', { name: 'Routes' }).first().click()
      await page.locator('a.track-card').nth(4).waitFor()
      await page.locator('.track-thumb img').nth(4).waitFor({ timeout: 60_000 })
      await page.waitForTimeout(800)
    })
    // weather along a planned route (0.18): level, alerts and tiles above the wind chart, pointing at the chart puts
    // the outlined boat with its badge on the map
    await shot('route-weather-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('link', { name: 'Routes' }).first().click()
      await page.locator('a.track-card', { hasText: 'Bagenkop' }).first().click()
      await page.getByRole('tab', { name: 'Weather' }).click()
      await page.locator('.topic-panel .u-over').waitFor()
      // the side panel scrolled so the passage (its two ends, then the level) sits just under the departure
      await page.evaluate(() => {
        const passage = document.querySelector('.route-passage')!
        let box = passage.parentElement
        while (box && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement
        if (!box) return
        // the departure is above the tabs: over the panel where that scrolls, else pinned at its top
        const controls = document.querySelector('.route-weather-controls')!
        const pinned = box.getBoundingClientRect().top + (box.contains(controls) ? controls.getBoundingClientRect().height : 0)
        box.scrollTop += passage.getBoundingClientRect().top - pinned - 12
        // … and further where the chart would not fit above the action bar
        const chart = document.querySelector('.topic-panel .uplot')!
        box.scrollTop += Math.max(0, chart.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom + 12)
      })
      const plot = (await page.locator('.topic-panel .u-over').boundingBox())!
      await page.mouse.move(plot.x + plot.width * 0.45, plot.y + plot.height / 2)
      await page.waitForTimeout(3500)
    })
    // drawing a route (0.32): along the Boontjes channel, through the bridge and lock at Kornwerderzand, whose Seamap tiles are among the test's
    await shot('route-draw-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      const call = await ownerApi()
      const { boats } = await call<{ boats: Array<{ id: string }> }>('GET', '/boats')
      const routes = `/boats/${boats[0]!.id}/routes`
      const coordinates = [[5.405, 53.176], [5.387, 53.1626], [5.3824, 53.1426], [5.3765, 53.1305], [5.3756, 53.1148], [5.3732, 53.1053], [5.3594, 53.0948], [5.3453, 53.087], [5.333, 53.079], [5.3351, 53.0739], [5.3369, 53.0693], [5.342, 53.06], [5.37, 53.054], [5.392, 53.0545]]
      const { route } = await call<{ route: { id: string } }>('POST', `${routes}/drawn`, { coordinates })
      await call('PATCH', `${routes}/${route.id}`, { startPlace: { name: 'Harlingen', country: 'NL' }, endPlace: { name: 'Makkum', country: 'NL' } })
      const airHeight = (height: number | null) => call('PATCH', `/boats/${boats[0]!.id}/details`, { airHeight: height })
      await airHeight(14)
      await page.goto(`${BASE}${routes}/${route.id}?edit=1`)
      await page.getByRole('region', { name: 'On the way' }).waitFor()
      // the fifth point selected, with its bin
      await page.getByRole('button', { name: 'Point 5', exact: true }).focus()
      await page.keyboard.press('Enter')
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.waitForTimeout(3500)
      await airHeight(null) // the other pictures are without
    })
    // a long passage being worked out, for the website: the real display; how far it is, is made up, as its tiles are not among the test's
    await shot('route-suggest-light', { ...near, viewport: { width: 1040, height: 760 }, deviceScaleFactor: 2 }, async (page) => {
      const call = await ownerApi()
      const { boats } = await call<{ boats: Array<{ id: string }> }>('GET', '/boats')
      const routes = `/boats/${boats[0]!.id}/routes`
      const { route } = await call<{ route: { id: string } }>('POST', `${routes}/drawn`, { coordinates: [[2.35, 51.07], [-1.62, 49.67]] })
      await page.route('**/api/v1/session', async (r) => {
        const res = await r.fetch()
        await r.fulfill({ response: res, json: { ...(await res.json()), suggestRoutes: true } })
      })
      // as the calculation has it once the first two parts are done
      const line = [[2.337, 51.064], [2.304, 51.064], [2.299, 51.064], [2.293, 51.064], [2.206, 51.06], [2.195, 51.06], [2.189, 51.06], [2.008, 51.06], [1.991, 51.06], [1.695, 50.988], [1.623, 50.943], [1.579, 50.915], [1.568, 50.908], [1.552, 50.894], [1.53, 50.87], [1.524, 50.853], [1.519, 50.839], [1.495, 50.784], [1.495, 50.784], [1.474, 50.738], [1.407, 50.652], [1.331, 50.595], [1.021, 50.427], [0.86, 50.381], [0.017, 50.146], [0.017, 50.146], [-0.814, 49.915], [-1.53, 49.716], [-1.574, 49.687], [-1.585, 49.68], [-1.618, 49.659]]
      let asked = 0
      await page.route('**/routes/suggest', async (r) => {
        await sleep(400)
        // the last one never comes: it stays as it is for the picture
        if (asked >= 2) return
        const progress = { step: 'parts', done: asked++ ? 2 : 0, of: 5, place: 'English Channel', line }
        await r.fulfill({ json: { status: 'pending', progress, draft: 1.5, airHeight: null, routes: [], blockers: [], detour: null, moved: { start: 0, end: 0 } } })
      })
      await page.goto(`${BASE}${routes}/${route.id}?edit=1`)
      await page.waitForTimeout(3500)
      await page.getByRole('button', { name: 'Calculate again' }).click()
      await page.locator('.passage-mark[data-done]').first().waitFor()
      await page.waitForTimeout(9000) // some seconds on the clock
      await call('DELETE', `${routes}/${route.id}`)
    }, false, false, async (page) => {
      const map = (await page.locator('.maplibregl-canvas').first().boundingBox())!
      return { x: map.x, y: map.y, width: map.width, height: map.height }
    })
    // enough water by departure and a tide gauge (0.36): the simulator's tide over the flats of the Wadden Sea off Harlingen
    const toKornwerderzand = async (page: Page) => {
      const call = await ownerApi()
      const { boats } = await call<{ boats: Array<{ id: string }> }>('GET', '/boats')
      const boat = `/boats/${boats[0]!.id}`
      const { route } = await call<{ route: { id: string } }>('POST', `${boat}/routes/drawn`, { coordinates: [[5.4, 53.175], [5.3994, 53.175], [5.3931, 53.1691], [5.389, 53.1654], [5.3841, 53.1501], [5.3803, 53.1397], [5.3754, 53.1309], [5.3754, 53.1136], [5.374, 53.1062], [5.3582, 53.0918], [5.3549, 53.0898], [5.3335, 53.0835]] })
      await call('PATCH', `${boat}/routes/${route.id}`, { startPlace: { name: 'Harlingen', country: 'NL' }, endPlace: { name: 'Kornwerderzand', country: 'NL' } })
      const tomorrow = new Date()
      tomorrow.setDate(tomorrow.getDate() + 1)
      tomorrow.setHours(12, 0, 0, 0)
      await page.goto(`${BASE}${boat}/routes/${route.id}?plan=1&depart=${encodeURIComponent(tomorrow.toISOString())}`)
      await page.locator('.depart-card').waitFor({ timeout: 60_000 })
      await page.getByRole('button', { name: /^Harlingen, tide gauge/ }).click()
      await page.locator('.gauge-line').waitFor()
      await page.waitForTimeout(3500)
      await call('DELETE', `${boat}/routes/${route.id}`)
    }
    await shot('route-tide-desktop-light', { ...desktop, colorScheme: 'light' }, toKornwerderzand)
    // the gauge's curve alone, for the website
    for (const colorScheme of ['light', 'dark'] as const)
      await shot(`gauge-${colorScheme}`, { ...near, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme }, toKornwerderzand, false, false, piece('.maplibregl-popup-content'))
    // when to leave with the current (0.39), for the website (site/): Harlingen to Terschelling, water and current both
    // matter; the page, and the departure cards alone, close up
    const toTerschelling = async (page: Page, look: (page: Page) => Promise<void>) => {
      const call = await ownerApi()
      const { boats } = await call<{ boats: Array<{ id: string }> }>('GET', '/boats')
      const boat = `/boats/${boats[0]!.id}`
      const { route } = await call<{ route: { id: string } }>('POST', `${boat}/routes/drawn`, { coordinates: [[5.4, 53.175], [5.3974, 53.1779], [5.3903, 53.1783], [5.3473, 53.1881], [5.3246, 53.1894], [5.3095, 53.1951], [5.3026, 53.2013], [5.3019, 53.2116], [5.2916, 53.2223], [5.2697, 53.2317], [5.2072, 53.2317], [5.19, 53.2399], [5.1811, 53.2498], [5.1662, 53.3174], [5.1674, 53.321], [5.1687, 53.3226], [5.1708, 53.3239], [5.1734, 53.3252], [5.1831, 53.3307], [5.1934, 53.3442], [5.225, 53.3549], [5.2271, 53.3561], [5.2264, 53.3565]] })
      try {
        await call('PATCH', `${boat}/routes/${route.id}`, { startPlace: { name: 'Harlingen', country: 'NL' }, endPlace: { name: 'Terschelling', country: 'NL' } })
        const tomorrow = new Date()
        tomorrow.setDate(tomorrow.getDate() + 1)
        tomorrow.setHours(9, 0, 0, 0)
        await page.goto(`${BASE}${boat}/routes/${route.id}?plan=1&depart=${encodeURIComponent(tomorrow.toISOString())}`)
        await page.locator('.depart-card').waitFor({ timeout: 60_000 })
        await page.locator('.departure-cell').first().waitFor({ timeout: 60_000 })
        await page.waitForTimeout(3500)
        await look(page)
      } finally {
        await call('DELETE', `${boat}/routes/${route.id}`)
      }
    }
    await shot('route-current-desktop-light', { ...near, viewport: { width: 1440, height: 900 } }, (page) => toTerschelling(page, async () => {}))
    // the same water in the four map styles, for the website
    for (const style of ['nautical', 'standard', 'seamap', 'satellite'])
      await shot(`style-${style}`, { ...near, viewport: { width: 1440, height: 900 } }, async (page) => {
        await page.evaluate((s) => localStorage.setItem('tellwind.mapStyle', s), style)
        await toTerschelling(page, async () => page.waitForTimeout(3000))
      }, false, false, async () => ({ x: 118, y: 64, width: 480, height: 360 }))
    // tall enough that nothing of the card lies under the buttons at the bottom
    await shot('departures-light', { ...near, viewport: { width: 1280, height: 1500 }, deviceScaleFactor: 2 }, (page) => toTerschelling(page, async () => {}), false, false, '.best-departures')
    // for the website's start page: one suggestion by daylight, and the week without the filters' dimming
    for (const colorScheme of ['light', 'dark'] as const) {
      const context = { ...near, viewport: { width: 1280, height: 1500 }, deviceScaleFactor: 2, colorScheme }
      await shot(`departures-one-${colorScheme}`, context, (page) => toTerschelling(page, async () => {}), false, false, async (page) =>
        (await page.locator('.best-departure').filter({ hasNotText: 'dark' }).first().boundingBox())!)
      await shot(`departures-week-${colorScheme}`, context, (page) => toTerschelling(page, async () => {
        for (const name of ['With the current', 'Arrive in daylight', 'With enough water']) {
          const filter = page.locator('.best-departures-filters').getByRole('button', { name })
          if ((await filter.count()) && (await filter.getAttribute('aria-pressed')) === 'true') await filter.click()
        }
        await page.mouse.move(5, 5)
        await page.waitForTimeout(1500)
      }), false, false, piece('.departure-strip'))
    }
    // a track's Weather tab (0.20): like a route's, the line by level with the topic's markers; the panel scrolled to
    // the tabs, pointing at the wind chart puts the outlined boat on the map
    await shot('track-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('link', { name: 'Tracks' }).first().click()
      await page.locator('a.track-card', { hasText: 'Kerteminde' }).first().click()
      await page.getByRole('region', { name: 'Summary' }).waitFor()
      await page.getByRole('tab', { name: 'Weather' }).click()
      await page.locator('.track-weather .u-over').first().waitFor()
      await page.evaluate(() => {
        const tabs = document.querySelector('[role="tablist"]')!
        let box = tabs.parentElement
        while (box && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement
        if (box) box.scrollTop += tabs.getBoundingClientRect().top - box.getBoundingClientRect().top - 8
      })
      const plot = (await page.locator('.track-weather .u-over').first().boundingBox())!
      await page.mouse.move(plot.x + plot.width * 0.55, plot.y + plot.height / 2)
      await page.waitForTimeout(3500)
    })
    await shot('replay-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('link', { name: 'Tracks' }).first().click()
      await page.locator('a.track-card', { hasText: 'Kerteminde' }).first().click()
      await page.getByRole('link', { name: 'Replay' }).click()
      // halfway: the boat out on the water, the rest of the route dashed ahead
      const time = page.getByLabel('Time in the track')
      const [min, max] = await time.evaluate((el: HTMLInputElement) => [Number(el.min), Number(el.max)])
      await time.fill(String(Math.round(min + (max - min) * 0.45)))
      await page.waitForTimeout(3500)
    })
    await shot('trip-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.goto(`${BASE}/boats/${boatId}/trips/${weekTripId}`)
      await page.getByRole('heading', { name: 'Round Funen', level: 1 }).waitFor()
      await page.waitForTimeout(3500)
    })
    await shot('stats-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('link', { name: 'Statistics' }).first().click()
      await page.getByRole('region', { name: 'Records' }).waitFor()
      await page.waitForTimeout(3500)
    }, true)
    await shot('polar-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('link', { name: 'Statistics' }).first().click()
      await page.getByRole('tab', { name: 'Polar diagram' }).click()
      await page.locator('.polar-label').first().waitFor()
      await page.waitForTimeout(500)
    })
    await shot('dashboard-phone-light', { ...phone, colorScheme: 'light' })
    await shot('instruments-phone-dark', { ...phone, colorScheme: 'dark' }, async (page) => {
      await page.getByRole('region', { name: 'Instruments', exact: true }).evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await page.waitForTimeout(500)
    })
    // what family and friends see: the shared day sail, live, without a login
    await shot(
      'share-phone-light',
      { ...phone, colorScheme: 'light' },
      async (page) => {
        await page.goto(BASE + sharePath)
        await page.getByRole('heading', { name: 'Day sail to Nyborg', level: 1 }).waitFor()
        await page.waitForTimeout(3500)
      },
      false,
      true,
    )
    // what the dashboard says of the course in other cases: the report of before, changed
    live.kill('SIGINT')
    await sleep(3000)
    await reportCourse(() => ({ ...following, pilotInTrackMode: true }))
    await course('course-track-mode-light')
    await reportCourse(() => ({ ...following, course: { ...(following.course as object), source: 'plotter', routeId: null, pointIndex: null, pointTotal: null } }))
    await course('course-plotter-light')
    await reportCourse(() => ({ ...following, course: null, pilotModeUnknown: true }))
    await course('course-unknown-pilot-light')
    await reportCourse(() => ({ ...following, course: null }))
    await course('course-send-light')
    await course(
      'course-send-dialog-light',
      async (page) => {
        await instruments(page)
        await page.getByRole('button', { name: 'Send to instruments' }).click()
        await page.getByRole('dialog').waitFor()
        await page.waitForTimeout(500)
      },
      '[role="dialog"], dialog[open]',
    )
    await browser.close()
  } finally {
    for (const p of procs) p.kill('SIGINT')
  }
}

await main()
