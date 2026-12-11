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

  // the history first and open; the weather along the route (0.16, simulated weather) in the second tab: arrival from the planning speed (set in
  // Settings only), the charts move an outlined boat along the route on the map
  await expect(page.getByRole('tab', { name: 'History', selected: true })).toBeVisible()
  await expect(page.getByText('No track has gone from one end of this route to the other yet.')).toBeVisible()
  await page.getByRole('tab', { name: 'Weather' }).click()
  await expect(page).toHaveURL(/\?tab=weather$/)
  const weather = page.getByRole('region', { name: 'Weather along the route' })
  const arrives = weather.getByText(/^Arrives/)
  await expect(arrives).toBeVisible()
  await expect(weather.getByRole('link', { name: '5.0 kn: no planning speed is set for the boat. Change it in Settings.' })).toHaveAttribute('href', '/settings')
  await weather.getByRole('button', { name: 'Laboe → Kiel' }).click()
  await expect(weather.getByRole('button', { name: 'Laboe → Kiel' })).toHaveAttribute('aria-pressed', 'true')
  await expect(weather.locator('.route-weather-table tbody tr').first()).toBeVisible()
  const chart = weather.locator('.time-chart').first()
  await chart.evaluate((el) => el.scrollIntoView({ block: 'center' })) // not behind the action bar fixed to the bottom
  const box = (await chart.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.locator('.map-boat-expected')).toHaveCount(1)
  // back to the history, the header stays; the map loses the weather's marks
  await page.getByRole('tab', { name: 'History' }).click()
  await expect(page).not.toHaveURL(/tab=/)
  await expect(page.getByRole('heading', { level: 1, name: 'Kiel ↔ Laboe' })).toBeVisible()
  await expect(page.locator('.map-boat-expected')).toHaveCount(0)
  await page.getByRole('button', { name: 'Delete route' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete route' }).click()
  await expect(page.getByRole('heading', { name: 'No routes yet' })).toBeVisible()
})
