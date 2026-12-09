import type { Page } from '@playwright/test'

/**
 * Answers the map hosts locally: a plain background style and empty tiles. The tests don't depend
 * on outside tile servers, and the map still runs its real code (WebGL, worker, layers).
 */
export async function stubMapHosts(page: Page): Promise<void> {
  // everything else empty; registered first, since Playwright tries the newest route first
  for (const host of ['https://tiles.openseamap.org/**', 'https://tiles.openwaters.io/**', 'https://tiles.versatiles.org/**']) {
    await page.route(host, (route) => route.fulfill({ status: 404, body: '' }))
  }
  await page.route('https://tiles.openfreemap.org/styles/**', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        version: 8,
        sources: {},
        layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#9cc0e0' } }],
      }),
    }),
  )
  await page.route('https://tiles.openwaters.io/seamap/style.json', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        version: 8,
        sources: {},
        layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#c8dcec' } }],
      }),
    }),
  )
}
