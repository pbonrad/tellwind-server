/**
 * Screenshots for the documentation (docs/screenshots/), made from simulator data only: never
 * from a real boat or the dev database.
 *
 *   npm run build && npm run screenshots
 *
 * Starts its own server (port 3400, database `tellwind_screenshots` next to the test databases,
 * simulated weather), uploads yesterday's day trip, then sails the Demo Boat live out of Kiel and
 * photographs the app while it is under way. Needs `npm run db:up` and a browser
 * (`npx playwright install chromium`, or PLAYWRIGHT_CHANNEL=chrome).
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, devices, type BrowserContextOptions, type Page } from '@playwright/test'
import pg from 'pg'

const ROOT = resolve(import.meta.dirname, '../..')
const OUT = join(ROOT, 'docs/screenshots')
const PORT = 3400
const BASE = `http://127.0.0.1:${PORT}`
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

async function main() {
  mkdirSync(OUT, { recursive: true })
  await freshDatabase()
  const procs: ChildProcess[] = []
  const server = spawn(process.execPath, ['server/src/main.ts'], {
    cwd: ROOT,
    env: { ...env, SIMULATED_WEATHER: 'true' },
    stdio: 'inherit',
  })
  procs.push(server)
  try {
    await waitFor(`${BASE}/readyz`)
    // yesterday's trip (tracks, place names), then sail now
    node(['server/src/sim/cli.ts', 'week', '--url', BASE])
    node(['server/src/sim/cli.ts', 'day-trip', '--url', BASE])
    const live = spawn(
      process.execPath,
      ['server/src/sim/cli.ts', 'live', '--url', BASE, '--route', 'kiel-lighthouse-laboe', '--speed', '60'],
      { cwd: ROOT, env, stdio: 'ignore' },
    )
    procs.push(live)
    await sleep(55_000) // under way for a while: a track, weather, history

    const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {})
    const shot = async (
      name: string,
      context: BrowserContextOptions,
      act: (page: Page) => Promise<void> = async () => {},
      fullPage = false,
    ) => {
      const ctx = await browser.newContext(context)
      const page = await ctx.newPage()
      await open(page)
      await act(page)
      await page.screenshot({ path: join(OUT, `${name}.png`), fullPage })
      await ctx.close()
      console.log(`  docs/screenshots/${name}.png`)
    }
    const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }
    const phone: BrowserContextOptions = { ...devices['iPhone 13'], deviceScaleFactor: 2 }

    await shot('dashboard-desktop-light', { ...desktop, colorScheme: 'light' })
    await shot('dashboard-desktop-dark', { ...desktop, colorScheme: 'dark' })
    await shot('history-desktop-dark', { ...desktop, colorScheme: 'dark' }, async (page) => {
      await page.getByRole('tab', { name: 'History' }).click()
      await page.waitForTimeout(1500)
    })
    await shot('standard-map-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('button', { name: /^Map style/ }).click()
      await page.getByRole('button', { name: /^Standard/ }).click()
      await page.waitForTimeout(3500)
    })
    await shot('tracks-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('link', { name: 'Tracks' }).first().click()
      await page.locator('a.track-card').nth(4).waitFor()
      // map thumbnails are drawn one after another: wait for those in view
      await page.locator('.track-thumb img').nth(4).waitFor({ timeout: 60_000 })
      await page.waitForTimeout(800)
    })
    await shot('track-desktop-light', { ...desktop, colorScheme: 'light' }, async (page) => {
      await page.getByRole('link', { name: 'Tracks' }).first().click()
      await page.locator('a.track-card', { hasText: 'Marstal' }).first().click()
      await page.getByRole('region', { name: 'Summary' }).waitFor()
      await page.waitForTimeout(3500)
    })
    await shot('dashboard-phone-light', { ...phone, colorScheme: 'light' })
    await shot('instruments-phone-dark', { ...phone, colorScheme: 'dark' }, async (page) => {
      await page.getByRole('region', { name: 'Conditions' }).evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await page.waitForTimeout(500)
    })
    await shot('login-phone-dark', { ...phone, colorScheme: 'dark' }, async (page) => {
      await page.getByRole('button', { name: /^Account menu/ }).click()
      await page.getByRole('button', { name: 'Log out' }).click()
      await page.getByRole('button', { name: 'Log in' }).waitFor()
    })
    await browser.close()
  } finally {
    for (const p of procs) p.kill('SIGINT')
  }
}

await main()
