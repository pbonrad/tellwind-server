import { expect, test } from '@playwright/test'
import { E2E } from './data.ts'
import { stubMapHosts } from './map-stub.ts'

// the simulator's tide gauges and currents (server/src/sim/fake-weather.ts), never the internet
test('tides and currents off and on again: symbols and an open panel go, the choice stays', async ({ page }) => {
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const { boats } = (await (await page.request.get('/api/v1/boats')).json()) as { boats: Array<{ id: string }> }
  const boatId = boats[0]!.id
  const headers = { origin: new URL(page.url()).origin }
  // the Vlie, beside its arrows
  const drawn = await page.request.post(`/api/v1/boats/${boatId}/routes/drawn`, { data: { coordinates: [[5.07, 53.38], [5.09, 53.25]] }, headers })
  const routeId = ((await drawn.json()) as { route: { id: string } }).route.id
  try {
    await page.goto(`/boats/${boatId}/routes/${routeId}`)
    const toggle = page.getByRole('button', { name: 'Tides and currents' })
    const arrows = page.locator('.map-current:not([hidden]):not(.empty)')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await arrows.first().click()
    const panel = page.getByRole('region', { name: 'Current', exact: true })
    await expect(panel).toBeVisible()
    // by keyboard: the open panel may lie over the button
    await toggle.press('Enter')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(panel).toHaveCount(0)
    await expect(page.locator('.map-current, .map-gauge')).toHaveCount(0)
    await page.reload()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.map-current, .map-gauge')).toHaveCount(0)
    await toggle.click()
    await expect(arrows.first()).toBeVisible()
  } finally {
    await page.request.delete(`/api/v1/boats/${boatId}/routes/${routeId}`, { headers })
  }
})
