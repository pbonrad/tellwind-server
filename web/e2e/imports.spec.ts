import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { E2E } from './data.ts'

// an anonymized Traccar export (see server/test/fixtures/import)
const FILE = fileURLToPath(new URL('../../server/test/fixtures/import/traccar.gpx', import.meta.url))

test('imports: preview a file, keep one track, import it, undo it', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  // in the account menu, not in the section nav
  await expect(page.getByRole('navigation', { name: 'Main' }).filter({ visible: true }).getByRole('link', { name: 'Imports' })).toHaveCount(0)
  await page.getByRole('button', { name: /menu for/i }).click()
  await page.getByRole('link', { name: 'Imports' }).click()

  await page.getByLabel('Choose a file').setInputFiles(FILE)
  const tracks = page.getByRole('region', { name: 'The 2 tracks it makes' })
  await expect(tracks.getByRole('listitem')).toHaveCount(2)
  await expect(page.getByRole('button', { name: /^Import \d+ points$/ })).toBeEnabled()

  // keep only the second track: fewer points
  const all = Number((await page.getByRole('button', { name: /^Import \d+ points$/ }).innerText()).match(/\d+/)![0])
  await tracks.getByRole('button', { name: 'Only this one' }).nth(1).click()
  await expect(page.getByRole('region', { name: 'The track it makes' })).toBeVisible()
  const button = page.getByRole('button', { name: /^Import \d+ points$/ })
  await expect(button).toBeEnabled()
  const kept = Number((await button.innerText()).match(/\d+/)![0])
  expect(kept).toBeLessThan(all)

  await button.click()
  await expect(page.getByText(`Imported ${kept} points from traccar.gpx.`)).toBeVisible()
  const earlier = page.getByRole('region', { name: 'Earlier imports' })
  await expect(earlier).toContainText('traccar.gpx')

  // undo: the list is empty again
  await earlier.getByRole('button', { name: 'Undo the import of traccar.gpx' }).click()
  await page.getByRole('dialog', { name: 'Undo this import?' }).getByRole('button', { name: 'Undo import' }).click()
  await expect(earlier).toHaveCount(0)
  expect(errors).toEqual([])
})
