import { defineConfig, devices } from '@playwright/test'
import { E2E_PORT, e2eDatabaseUrl } from './e2e/data.ts'

/**
 * Browser tests against the real server (built web app + API) on a database of their own.
 * Needs the dev Postgres (`npm run db:up`) and a build (`npm run build`). Browser:
 * `npx playwright install chromium`, or PLAYWRIGHT_CHANNEL=chrome to use an installed Chrome.
 */
const port = E2E_PORT

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
    ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'node web/e2e/prepare.mjs && node server/src/main.ts',
    cwd: '..',
    url: `http://127.0.0.1:${port}/readyz`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      DATABASE_URL: e2eDatabaseUrl(),
      PORT: String(port),
      HOST: '127.0.0.1',
      LOG_LEVEL: 'warn',
      OPENWEATHERMAP_API_KEY: '',
      // weather and place names from the simulator (mooring mode fetches the weather and forecast)
      SIMULATED_WEATHER: 'true',
      // bridges and locks along routes (0.22) from the test tiles around Kornwerderzand: never the internet
      SEAMAP_TILES_URL: new URL('../server/test/fixtures/seamap', import.meta.url).href,
      REGISTERS_ENABLED: 'false',
      SHIP_ROUTES_ENABLED: 'false',
      SOUNDINGS_ENABLED: 'false',
      // and the depths (0.33) around the Afsluitdijk, Harlingen, Enkhuizen and Lemmer
      SEASCAPE_TILES_URL: new URL('../server/test/fixtures/seascape', import.meta.url).href,
      // suggested routes (0.34) by those depths
      ROUTING_ENABLED: 'true',
    },
  },
})
