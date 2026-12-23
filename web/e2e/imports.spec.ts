import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import pg from 'pg'
import { createKey } from '../../server/src/keys.ts'
import { E2E, e2eDatabaseUrl } from './data.ts'

// an anonymized Traccar export (see server/test/fixtures/import)
const FILE = fileURLToPath(new URL('../../server/test/fixtures/import/traccar.gpx', import.meta.url))

test('imports: preview a file, keep one track, import it, undo it', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  // in the account menu, not in the section nav
  await expect(page.getByRole('navigation', { name: 'Main' }).filter({ visible: true }).getByRole('link', { name: 'Imports' })).toHaveCount(0)
  await page.getByRole('button', { name: /menu for/i }).click()
  await page.getByRole('link', { name: 'Imports' }).click()

  await page.getByLabel('Choose a file').setInputFiles(FILE)
  const tracks = page.getByRole('region', { name: 'The 2 tracks it makes' })
  await expect(tracks.getByRole('listitem')).toHaveCount(2)
  await expect(page.getByRole('button', { name: /^Import \d+ points$/ })).toBeEnabled()

  // keep only the second track: fewer points
  const all = Number((await page.getByRole('button', { name: /^Import \d+ points$/ }).innerText()).match(/\d+/)![0])
  await tracks.getByRole('button', { name: 'Only this one' }).nth(1).click()
  await expect(page.getByRole('region', { name: 'The track it makes' })).toBeVisible()
  const button = page.getByRole('button', { name: /^Import \d+ points$/ })
  await expect(button).toBeEnabled()
  const kept = Number((await button.innerText()).match(/\d+/)![0])
  expect(kept).toBeLessThan(all)

  await button.click()
  await expect(page.getByText(`Imported ${kept} points from traccar.gpx.`)).toBeVisible()
  const earlier = page.getByRole('region', { name: 'Earlier imports' })
  await expect(earlier).toContainText('traccar.gpx')

  // undo: the list is empty again
  await earlier.getByRole('button', { name: 'Undo the import of traccar.gpx' }).click()
  await page.getByRole('dialog', { name: 'Undo this import?' }).getByRole('button', { name: 'Undo import' }).click()
  await expect(earlier).toHaveCount(0)
  expect(errors).toEqual([])
})

test('imports: tracks from Signal K are looked for, chosen, imported and undone', async ({ page, baseURL, isMobile }) => {
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl() })
  const { token } = await createKey(pool, E2E.boatId, 'e2e-tracks')
  await pool.end()
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  // the plugin on board: asks for the plan, answers a search with two passages
  const plan = async () => {
    const res = await fetch(`${baseURL}/api/v1/boat/plan?features=tracks&boatId=${encodeURIComponent(E2E.boatId)}`, { headers })
    return (await res.json()) as { tracks: { requestId: string } | null }
  }
  const sail = (from: string) => Array.from({ length: 121 }, (_, i) => [Date.parse(from) + i * 60_000, 10.2, 54.4 + i / 720])
  await plan()

  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  await page.getByRole('button', { name: /menu for/i }).click()
  await page.getByRole('link', { name: 'Imports' }).click()
  const card = page.getByRole('region', { name: 'From Signal K' })
  await card.getByRole('button', { name: /Look for tracks|Refresh/ }).click()
  await expect(card.getByText('Asking the boat')).toBeVisible()
  const { tracks } = await plan()
  const res = await fetch(`${baseURL}/api/v1/boat/tracks`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ boatId: E2E.boatId, requestId: tracks!.requestId, points: [...sail('2025-06-01T08:00:00Z'), ...sail('2025-06-03T08:00:00Z')], done: true, problem: null }),
  })
  expect(res.status).toBe(204)

  await expect(card.getByRole('group', { name: '2 tracks not in Tellwind' }).getByRole('listitem')).toHaveCount(2)

  // the wheel over the map scrolls the page; in full screen it zooms the map again
  const map = card.locator('.maplibregl-canvas-container')
  await expect(map).toHaveClass(/maplibregl-cooperative-gestures/)
  if (!isMobile) {
    await map.scrollIntoViewIfNeeded()
    await page.evaluate(() => window.scrollTo(0, 0))
    const box = (await map.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 20)
    await page.mouse.wheel(0, 200)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(50)
  }
  await card.getByRole('button', { name: 'Full screen' }).click()
  await expect(map).not.toHaveClass(/maplibregl-cooperative-gestures/)
  await card.getByRole('button', { name: 'Leave full screen' }).click()
  await expect(map).toHaveClass(/maplibregl-cooperative-gestures/)

  await card.getByRole('listitem').getByRole('checkbox').first().check()
  await card.getByRole('button', { name: 'Import 1 track' }).click()
  await expect(page.getByText(/Imported \d+ points from Signal K/)).toBeVisible()
  await expect(card.getByRole('group', { name: '1 track not in Tellwind' })).toBeVisible()

  const earlier = page.getByRole('region', { name: 'Earlier imports' })
  await earlier.getByRole('button', { name: 'Undo the import of Signal K' }).click()
  await page.getByRole('dialog', { name: 'Undo this import?' }).getByRole('button', { name: 'Undo import' }).click()
  await expect(card.getByRole('group', { name: '2 tracks not in Tellwind' })).toBeVisible()
})
