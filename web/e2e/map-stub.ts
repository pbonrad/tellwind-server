import type { Page } from '@playwright/test'

/**
 * Answers the map hosts locally: a plain background style and empty tiles. The tests don't depend
 * on outside tile servers, and the map still runs its real code (WebGL, worker, layers).
 */
export async function stubMapHosts(page: Page): Promise<void> {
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
  await page.route('https://tiles.openseamap.org/**', (route) => route.fulfill({ status: 404, body: '' }))
}
