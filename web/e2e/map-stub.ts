import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'

/** Open Waters Seamap tiles the server tests use (around Kornwerderzand, Harlingen, Enkhuizen; zoom 14 only). */
const SEAMAP_FIXTURES = new URL('../../server/test/fixtures/seamap/', import.meta.url)
const SEAMAP_TILES = 'https://tiles.openwaters.io/seamap/{z}/{x}/{y}.pbf'

/**
 * Answers the map hosts locally: a plain background style and empty tiles. The tests don't depend
 * on outside tile servers, and the map still runs its real code (WebGL, worker, layers).
 * `seamapTiles`: Seamap's tiles from the test fixtures (seamark pop-ups, 0.22), the Sea chart with a dot per seamark.
 */
export async function stubMapHosts(page: Page, opts: { seamapTiles?: boolean } = {}): Promise<void> {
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
  const seamap = opts.seamapTiles ? { seamap: { type: 'vector', tiles: [SEAMAP_TILES], minzoom: 14, maxzoom: 14 } } : {}
  await page.route('https://tiles.openwaters.io/seamap/style.json', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        version: 8,
        sources: seamap,
        layers: [
          { id: 'background', type: 'background', paint: { 'background-color': '#c8dcec' } },
          ...(opts.seamapTiles ? [{ id: 'buoys', type: 'circle', source: 'seamap', 'source-layer': 'seamark', paint: { 'circle-radius': 4, 'circle-color': '#c2410c' } }] : []),
        ],
      }),
    }),
  )
  if (!opts.seamapTiles) return
  await page.route('https://tiles.openwaters.io/seamap/tiles.json', (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ tilejson: '3.0.0', tiles: [SEAMAP_TILES], minzoom: 14, maxzoom: 14 }) }),
  )
  await page.route(/^https:\/\/tiles\.openwaters\.io\/seamap\/\d+\/\d+\/\d+\.pbf$/, async (route) => {
    const [z, x, y] = new URL(route.request().url()).pathname.split('/').slice(-3)
    try {
      const body = await readFile(new URL(`${z}/${x}/${y}`, SEAMAP_FIXTURES))
      await route.fulfill({ contentType: 'application/x-protobuf', body })
    } catch {
      await route.fulfill({ status: 404, body: '' })
    }
  })
}
