import { expect, test } from '@playwright/test'
import { E2E } from './data.ts'

test('log in, see the boat, open a section, reload, log out', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill('wrong')
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page.getByRole('alert')).toHaveText('Wrong username or password.')

  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page.getByRole('heading', { name: E2E.boatName })).toBeVisible()
  await expect(page).toHaveURL(/\/boats\/\d+$/)

  // the visible navigation: top bar on desktop, tab bar on phones
  await page.getByRole('navigation', { name: 'Main' }).filter({ visible: true }).getByRole('link', { name: 'Tracks' }).click()
  await expect(page.getByRole('heading', { name: 'Tracks', level: 1 })).toBeVisible()

  // deep links work after a reload (the server answers app paths with index.html)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Tracks', level: 1 })).toBeVisible()

  await page.getByRole('button', { name: `Account menu for ${E2E.username}` }).click()
  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.goto('/boats/1/tracks')
  await expect(page).toHaveURL(/\/login\?next=%2Fboats%2F1%2Ftracks$/)

  expect(errors.filter((e) => !e.includes('401'))).toEqual([]) // 401 = the expected "not logged in" answers
})

test('the strict Content-Security-Policy is in place and nothing violates it', async ({ page }) => {
  const violations: string[] = []
  page.on('console', (m) => /Content.Security.Policy/i.test(m.text()) && violations.push(m.text()))
  const res = await page.goto('/login')
  expect(res?.headers()['content-security-policy']).toContain("script-src 'self'")
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible()
  expect(violations).toEqual([])
})

test('light/dark switch: works on the login page and in the app, and is remembered', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/login')
  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-theme', 'light')
  await page.getByRole('button', { name: 'Switch to dark mode' }).click()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  expect(background).toBe('rgb(13, 22, 32)') // --bg in dark

  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await page.reload()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: 'Switch to light mode' }).click()
  await expect(html).toHaveAttribute('data-theme', 'light')
})
