import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { E2E, E2E_PORT, e2eDatabaseUrl } from './data.ts'
import { stubMapHosts } from './map-stub.ts'

const KN = 1852 / 3600
let apiKey: string
let boatId: string
let boatName: string

/** A boat of its own per run, with a key, through the admin CLI. */
test.beforeEach(({}, info) => {
  boatId = `urn:mrn:signalk:uuid:${randomUUID()}`
  boatName = `Tracks ${info.project.name}`
  const out = execFileSync(process.execPath, ['server/src/cli.ts', 'key', 'create', boatId, '--label', 'e2e', '--name', boatName, '--user', E2E.username], {
    cwd: '..',
    env: { ...process.env, DATABASE_URL: e2eDatabaseUrl() },
    encoding: 'utf8',
  })
  apiKey = /tw_[A-Za-z0-9_-]+/.exec(out)![0]
})

/** Sailing north at 5 kn, one snapshot per minute, from `start` for `minutes`; standing still before and after. */
function trip(start: Date, minutes: number, fromLat: number) {
  return Array.from({ length: minutes + 10 }, (_, i) => {
    const moving = i >= 5 && i < minutes + 5
    const lat = fromLat + Math.max(0, Math.min(i - 5, minutes)) * 0.0014
    return {
      ts: new Date(start.getTime() + i * 60_000).toISOString(),
      intervalSeconds: 60,
      samples: 60,
      values: {
        'navigation.position': { latitude: lat, longitude: 10.15 },
        'navigation.speedOverGround': { avg: moving ? 5 * KN : 0, min: moving ? 4.5 * KN : 0, max: moving ? 5.5 * KN : 0, n: 60 },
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

test('tracks: list, merge, rename a place, export, delete', async ({ page }) => {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  await stubMapHosts(page)

  // two trips two days ago with an hour's wait in between: two tracks
  const day = new Date(Date.now() - 2 * 86_400_000)
  day.setUTCHours(8, 0, 0, 0)
  await upload(page, trip(day, 30, 54.33))
  await upload(page, trip(new Date(day.getTime() + 105 * 60_000), 30, 54.33 + 30 * 0.0014))

  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const { boats } = (await (await page.request.get('/api/v1/boats')).json()) as { boats: Array<{ id: string; name: string }> }
  const id = boats.find((b) => b.name === boatName)!.id
  await page.goto(`/boats/${id}/tracks`)

  // tracks are built in the background: wait for both
  await expect(async () => {
    await page.reload()
    await expect(page.locator('a.track-card')).toHaveCount(2, { timeout: 1000 })
  }).toPass({ timeout: 20_000 })

  // merge them
  await page.getByRole('button', { name: 'Select' }).click()
  for (const box of await page.getByRole('checkbox').all()) await box.check()
  await page.getByRole('button', { name: 'Merge' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Merge' }).click()
  await expect(page).toHaveURL(/\/tracks\/\d+$/)
  await expect(page.getByText('Edited', { exact: true })).toBeVisible()
  // first start to last end, the wait included (two half-hour trips ~1 h 45 min apart)
  await expect(page.getByRole('region', { name: 'Summary' })).toContainText(/2 h \d\d min/)

  // rename the start
  await page.getByRole('button', { name: 'Correct name: Start' }).click()
  await page.getByLabel('Place').fill('Kiel Seebad')
  await page.getByLabel('Country').fill('DE')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Kiel Seebad →')

  // export: a GPX download
  await page.getByRole('button', { name: 'Export' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /^GPX/ }).click()])
  expect(download.suggestedFilename()).toMatch(/\.gpx$/)

  // delete: back to an empty list
  await page.getByRole('button', { name: 'Delete track' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page).toHaveURL(new RegExp(`/boats/${id}/tracks$`))
  await expect(page.getByRole('heading', { name: 'No tracks yet' })).toBeVisible()

  expect(problems).toEqual([])
})
