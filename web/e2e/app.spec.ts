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

test('nothing makes a page wider than the screen: long boat names in the header, every Settings tab', async ({ page }) => {
  let count = 1
  await page.route('**/api/v1/boats', async (route) => {
    const res = await route.fetch()
    const { boats } = (await res.json()) as { boats: Array<Record<string, unknown>> }
    const long = Array.from({ length: count }, (_, i) => ({ ...boats[0]!, id: i ? `x${i}` : boats[0]!.id, name: `Wanderer of the Northern Seas ${i + 1}` }))
    await route.fulfill({ response: res, json: { boats: long } })
  })
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const tooWide: string[] = []
  // one boat: its name; two: the boat menu
  for (count of [1, 2]) {
    for (const width of [320, 360, 412, 721, 800, 861, 1101]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/settings')
      await expect(page.getByRole('banner').getByRole('button', { name: 'Get notifications' })).toBeVisible()
      for (const tab of ['Boat', 'Connections', 'Instruments', 'Notifications', 'Account']) {
        await page.getByRole('tab', { name: tab }).click()
        await expect(page.getByRole('tabpanel', { name: tab }).locator('.card').first()).toBeVisible()
        await expect(page.getByRole('tab', { name: tab })).toBeInViewport({ ratio: 0.95 }) // the bar scrolls to it on phones
        const wide = await page.evaluate(() => document.documentElement.scrollWidth)
        if (wide > width) tooWide.push(`${tab}, ${count} boat(s) at ${width} px: ${wide} px`)
      }
    }
  }
  expect(tooWide).toEqual([])
  // opened by a link, the last tab is in view too
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/settings?tab=account')
  await expect(page.getByRole('tab', { name: 'Account' })).toBeInViewport({ ratio: 0.95 })
})

test('a page left open over a server update loads again by itself, but only offers it while something is typed', async ({ page }) => {
  await page.goto('/login')
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible()
  // the server's page now names other files; the reload itself (a navigation) gets the real one
  await page.route('**/', async (route) => {
    if (route.request().isNavigationRequest()) return route.fallback()
    const res = await route.fetch()
    await route.fulfill({ response: res, body: (await res.text()).replace(/\/assets\/index-[\w-]+\.js/, '/assets/index-newer.js') })
  })
  const comeBack = () => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
  await page.evaluate(() => Object.assign(window, { before: true }))
  const same = () => page.evaluate(() => 'before' in window)

  await page.getByLabel('Username').fill('someone')
  const asked = page.waitForResponse((r) => new URL(r.url()).pathname === '/')
  await comeBack()
  await asked
  expect(await same()).toBe(true)
  await expect(page.getByLabel('Username')).toHaveValue('someone')

  await page.goto('/setup')
  await page.goto('/login')
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible()
  await page.evaluate(() => Object.assign(window, { before: true }))
  const loaded = page.waitForEvent('load')
  await comeBack()
  await loaded
  expect(await same()).toBe(false)
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible()
})
