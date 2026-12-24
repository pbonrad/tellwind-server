import { expect, test } from '@playwright/test'
import { E2E } from './data.ts'
import { stubMapHosts } from './map-stub.ts'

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
  await page.getByRole('form', { name: 'Edit trip' }).getByLabel('Title').fill(`${title}!`)
  await page.getByRole('form', { name: 'Edit trip' }).getByRole('button', { name: 'Save' }).click()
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

const point = (lat: number) => `<rtept lat="${lat}" lon="10.6"/>`
const PLAN = `<gpx version="1.1" creator="Trip planner"><rte><name>one</name>${point(54.5)}${point(54.7)}</rte><rte><name>two</name>${point(54.9)}${point(54.7)}</rte></gpx>`

test('trips: plan one from routes, change the order, share it with and without the plan', async ({ page, browser, baseURL }, info) => {
  await stubMapHosts(page)
  const title = `Planned ${info.project.name}`
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const boat = new URL(page.url()).pathname.split('/')[2]!
  const api = `/api/v1/boats/${boat}`
  const headers = { origin: baseURL! }
  const imported = await (await page.request.post(`${api}/routes`, { headers: { ...headers, 'content-type': 'application/gpx+xml' }, data: PLAN })).json()
  const ids = (imported.routes as Array<{ route: { id: string } }>).map((r) => r.route.id)
  const day = 86_400_000
  const trip = await (
    await page.request.post(`${api}/trips`, { headers, data: { title, start: new Date(Date.now() + 90 * day).toISOString(), end: new Date(Date.now() + 99 * day).toISOString() } })
  ).json()
  try {
    await page.goto(`/boats/${boat}/trips/${trip.id}`)
    const plan = page.getByRole('region', { name: 'Planned route' })
    await plan.getByRole('button', { name: 'Add leg' }).click()
    const picker = page.getByRole('dialog', { name: 'Add leg' })
    await picker.getByRole('searchbox').fill('Trip planner')
    // both routes, each both ways
    await expect(picker.getByRole('listitem')).toHaveCount(4)
    await picker.getByRole('listitem').first().getByRole('button').click()
    await expect(picker.getByText(/^Added: /)).toBeVisible()
    await picker.getByRole('region', { name: /^From / }).getByRole('button').first().click()
    await picker.getByRole('button', { name: 'Done' }).click()
    await expect(plan.getByRole('listitem')).toHaveCount(2)
    await expect(plan.getByText(/^2 legs/)).toBeVisible()

    await plan.getByRole('button', { name: 'Edit order' }).click()
    const edit = page.getByRole('group', { name: 'Edit the legs' })
    await edit.getByRole('button', { name: /^Remove / }).nth(1).click()
    // one leg is listed before the save already: without waiting for its answer the reload could cut it off
    const legs = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/legs') && r.ok())
    await plan.getByRole('button', { name: 'Save' }).click()
    await legs
    await expect(plan.getByRole('listitem')).toHaveCount(1)
    await page.reload()
    await expect(plan.getByText(/^1 leg /)).toBeVisible()

    await page.getByRole('button', { name: 'Share' }).click()
    const share = page.getByRole('dialog', { name: 'Share this trip' })
    await expect(share.getByRole('checkbox', { name: /Show the planned route/ })).not.toBeChecked()
    await share.getByRole('button', { name: 'Create link' }).click()
    const path = new URL(await share.getByRole('textbox', { name: 'Public link' }).inputValue()).pathname
    const visitor = await browser.newContext()
    const shared = await visitor.newPage()
    await stubMapHosts(shared)
    await shared.goto(baseURL + path)
    await expect(shared.getByRole('heading', { name: title, level: 1 })).toBeVisible()
    await expect(shared.getByRole('region', { name: 'Planned route' })).toHaveCount(0)
    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok())
    await share.getByRole('checkbox', { name: /Show the planned route/ }).click()
    await saved
    await shared.reload()
    await expect(shared.getByRole('region', { name: 'Planned route' }).getByRole('listitem')).toHaveCount(1)
    await visitor.close()
  } finally {
    // the boat's routes and trips are empty again for the other tests
    await page.request.delete(`${api}/trips/${trip.id}`, { headers })
    for (const id of ids) await page.request.delete(`${api}/routes/${id}`, { headers })
  }
})
