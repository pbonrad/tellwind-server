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
  await page.getByRole('button', { name: 'Delete route' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete route' }).click()
  await expect(page.getByRole('heading', { name: 'No routes yet' })).toBeVisible()
})
