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

  // the weather along the route (0.16, simulated weather): arrival from the planning speed, a faster look arrives
  // sooner, the charts move an outlined boat along the route on the map
  const weather = page.getByRole('region', { name: 'Weather along the route' })
  const arrives = weather.getByText(/^Arrives/)
  await expect(arrives).toBeVisible()
  const before = await weather.locator('.route-weather-summary').textContent()
  await weather.getByLabel('Speed (kn)').fill('10')
  await expect(weather.locator('.route-weather-summary')).not.toHaveText(before!)
  await weather.getByRole('button', { name: 'Laboe → Kiel' }).click()
  await expect(weather.getByRole('button', { name: 'Laboe → Kiel' })).toHaveAttribute('aria-pressed', 'true')
  await expect(weather.locator('.route-weather-table tbody tr').first()).toBeVisible()
  const chart = weather.locator('.time-chart').first()
  await chart.scrollIntoViewIfNeeded()
  const box = (await chart.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.locator('.map-boat-expected')).toHaveCount(1)
  await page.getByRole('button', { name: 'Delete route' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete route' }).click()
  await expect(page.getByRole('heading', { name: 'No routes yet' })).toBeVisible()
})
