import { defineConfig, devices } from '@playwright/test'

/**
 * Browser tests against the real server (built web app + API) on a database of their own.
 * Needs the dev Postgres (`npm run db:up`) and a build (`npm run build`). Browser:
 * `npx playwright install chromium`, or PLAYWRIGHT_CHANNEL=chrome to use an installed Chrome.
 */
const port = Number(process.env.E2E_PORT ?? 3100)
const base = process.env.TEST_DATABASE_URL ?? 'postgres://tellwind:tellwind@127.0.0.1:5432/tellwind_test'
const databaseUrl = new URL(base)
databaseUrl.pathname = '/tellwind_e2e'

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
      DATABASE_URL: databaseUrl.toString(),
      PORT: String(port),
      HOST: '127.0.0.1',
      LOG_LEVEL: 'warn',
      OPENWEATHERMAP_API_KEY: '',
    },
  },
})
