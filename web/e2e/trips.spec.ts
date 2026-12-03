import { expect, test } from '@playwright/test'
import { E2E } from './data.ts'

test('trips: create one, see it in the list, edit it, delete it', async ({ page, browser, baseURL }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const title = `Summer ${info.project.name}`

  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  await page.getByRole('navigation', { name: 'Main' }).filter({ visible: true }).getByRole('link', { name: 'Trips' }).click()

  await page.getByRole('button', { name: 'New trip' }).click()
  const dialog = page.getByRole('dialog', { name: 'New trip' })
  await dialog.getByLabel('Title').fill(title)
  await dialog.getByLabel('Description (optional)').fill('Islands and anchorages')
  await dialog.getByRole('button', { name: 'Create trip' }).click()

  // the new trip opens: it starts today, so it is current
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible()
  await expect(page.getByText('Islands and anchorages')).toBeVisible()

  // share it: a public link
  await page.getByRole('button', { name: 'Share' }).click()
  const share = page.getByRole('dialog', { name: 'Share this trip' })
  await share.getByRole('button', { name: 'Create link' }).click()
  await expect(share.getByRole('textbox', { name: 'Public link' })).toHaveValue(/\/share\/[\w-]{20,}$/)
  const url = await share.getByRole('textbox', { name: 'Public link' }).inputValue()
  await expect(share.getByRole('button', { name: 'Create link' })).toHaveCount(0) // one link per trip
  await share.getByRole('button', { name: 'Close' }).click()
  await expect(page.locator('.track-date .badge', { hasText: 'Shared' })).toBeVisible()

  // a visitor without login sees the trip (live: it is on now)
  const visitor = await browser.newContext()
  const shared = await visitor.newPage()
  shared.on('pageerror', (e) => errors.push(e.message))
  await shared.goto(baseURL + new URL(url).pathname)
  await expect(shared.getByRole('heading', { name: title, level: 1 })).toBeVisible()
  await expect(shared.getByText('Islands and anchorages')).toBeVisible()
  await expect(shared.getByRole('button', { name: 'Log out' })).toHaveCount(0)
  await visitor.close()

  await page.getByRole('button', { name: 'Edit trip' }).click()
  await page.getByRole('dialog', { name: 'Edit trip' }).getByLabel('Title').fill(`${title}!`)
  await page.getByRole('dialog', { name: 'Edit trip' }).getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('heading', { name: `${title}!`, level: 1 })).toBeVisible()

  await page.getByRole('link', { name: 'Trips' }).first().click()
  await expect(page.getByRole('region', { name: 'Now' }).getByRole('link', { name: new RegExp(`${title}!`) })).toBeVisible()
  await page.getByRole('region', { name: 'Now' }).getByRole('link', { name: new RegExp(`${title}!`) }).click()

  await page.getByRole('button', { name: 'Delete trip' }).click()
  await page.getByRole('dialog', { name: 'Delete this trip?' }).getByRole('button', { name: 'Delete' }).click()
  await expect(page).toHaveURL(/\/trips$/)
  await expect(page.getByRole('link', { name: new RegExp(`${title}!`) })).toHaveCount(0)

  expect(errors).toEqual([])
})
