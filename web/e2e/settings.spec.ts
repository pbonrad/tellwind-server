import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { E2E_PORT, e2eDatabaseUrl } from './data.ts'

const PASSWORD = 'setup-password-123'

/**
 * A new user without a boat (one per run: desktop, phone): sets the boat up, generates the
 * plugin's API key in the app, and the first upload with it links the boat.
 */
test('a new user sets up the boat, generates its key, and the boat comes online', async ({ page }, info) => {
  const username = `setup-${info.project.name}`.replace(/[^\w.-]/g, '-')
  execFileSync(process.execPath, ['server/src/cli.ts', 'user', 'set-password', username], {
    cwd: '..',
    env: { ...process.env, DATABASE_URL: e2eDatabaseUrl() },
    input: PASSWORD,
  })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))

  await page.goto('/boats/1/tracks')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Log in' }).click()

  // nothing else opens before the boat is set up
  await expect(page.getByRole('heading', { name: 'Set up your boat' })).toBeVisible()
  await expect(page).toHaveURL(/\/settings$/)
  await page.getByLabel('Boat name').fill('Setup Sloop')
  await page.getByRole('button', { name: 'Create boat' }).click()

  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Connections' })).toHaveAttribute('aria-selected', 'true') // the key comes next
  await expect(page.getByText('Never: no data received yet')).toBeVisible()
  // the empty dashboard leads to the steps, which start with installing the plugin
  await page.goto('/')
  await page.getByRole('link', { name: 'Connect the boat' }).click()
  await expect(page.getByText(/Appstore → Available/)).toBeVisible()
  await page.getByRole('button', { name: 'Generate API key' }).click()
  const token = await page.getByRole('textbox', { name: 'API key' }).inputValue()
  expect(token).toMatch(/^tw_[\w-]{43}$/)

  const signalkId = `urn:mrn:signalk:uuid:${randomUUID()}`
  const ts = new Date()
  ts.setUTCSeconds(0, 0)
  const res = await page.request.post(`http://127.0.0.1:${E2E_PORT}/api/v1/ingest`, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    data: {
      schemaVersion: 2,
      boatId: signalkId,
      sentAt: new Date().toISOString(),
      records: [{ ts: ts.toISOString(), intervalSeconds: 60, samples: 60, values: { 'navigation.position': { latitude: 54.33, longitude: 10.15 } } }],
    },
  })
  expect(res.status()).toBe(200)

  await page.reload()
  await expect(page.getByText(/^Online · last upload/)).toBeVisible()
  await expect(page.getByText(signalkId)).toBeVisible()
  await expect(page.getByText(/Appstore → Available/)).toHaveCount(0) // done

  // the account menu leads back here from anywhere
  await page.getByRole('navigation', { name: 'Main' }).filter({ visible: true }).getByRole('link', { name: 'Tracks' }).click()
  await expect(page.getByRole('heading', { name: 'Tracks', level: 1 })).toBeVisible()
  await page.getByRole('button', { name: `Account menu for ${username}` }).click()
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByLabel('Boat name')).toHaveValue('Setup Sloop')

  expect(errors).toEqual([])
})
