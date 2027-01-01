import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { E2E, E2E_PORT, e2eDatabaseUrl } from './data.ts'
import { stubMapHosts } from './map-stub.ts'

/**
 * Automated accessibility check (axe: WCAG 2.1 A/AA, contrast included) of every page in light and
 * dark. Colours don't depend on the screen size, so desktop only.
 */
let boatId: string
const ROOT = new URL('../../', import.meta.url).pathname

test.beforeAll(({}, info) => {
  test.skip(info.project.name !== 'desktop', 'colours and structure are the same on phones')
  // a boat of its own with a simulated day trip (tracks, places, weather)
  boatId = `urn:mrn:signalk:uuid:${randomUUID()}`
  execFileSync(
    process.execPath,
    ['server/src/sim/cli.ts', 'day-trip', '--url', `http://127.0.0.1:${E2E_PORT}`, '--boat', boatId, '--user', E2E.username],
    { cwd: ROOT, env: { ...process.env, DATABASE_URL: e2eDatabaseUrl() }, encoding: 'utf8' },
  )
})

async function check(page: Page, what: string) {
  await page.waitForLoadState('networkidle')
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .exclude('.maplibregl-canvas') // map pixels are not text
    .analyze()
  const found = result.violations.map((v) => ({
    page: what,
    rule: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.slice(0, 5).map((n) => `${n.target.join(' ')}: ${n.failureSummary?.split('\n').slice(1).join(' ')}`),
  }))
  return found
}

for (const theme of ['light', 'dark'] as const) {
  test(`accessibility: every page, ${theme}`, async ({ page, browser, baseURL }) => {
    test.setTimeout(120_000)
    await stubMapHosts(page)
    await page.addInitScript((t) => localStorage.setItem('tellwind.theme', t), theme)
    const found: unknown[] = []

    await page.goto('/login')
    found.push(...(await check(page, 'login')))
    await page.getByLabel('Username').fill(E2E.username)
    await page.getByLabel('Password').fill(E2E.password)
    await page.getByRole('button', { name: 'Log in' }).click()
    await page.waitForURL(/\/boats\//)

    const { boats } = await (await page.request.get('/api/v1/boats')).json()
    const boat = boats.find((b: { signalkId: string | null }) => b.signalkId === boatId)
    const base = `/boats/${boat.id}`
    await expect.poll(async () => (await (await page.request.get(`/api/v1${base}/dashboard`)).json()).track, { timeout: 20_000 }).not.toBeNull()

    // back in Kiel since last evening: mooring mode, with the weather and forecast there
    await page.goto(base)
    await page.getByRole('region', { name: 'Forecast' }).waitFor()
    found.push(...(await check(page, 'dashboard (mooring mode)')))
    // weather at a point picked on the map: the popup and the whole card
    const mapCanvas = page.locator('.boat-map-canvas canvas')
    const mapBox = (await mapCanvas.boundingBox())!
    await mapCanvas.click({ position: { x: mapBox.width * 0.25, y: mapBox.height * 0.55 } })
    await page.getByRole('region', { name: 'Weather at the picked point' }).getByRole('button', { name: 'Forecast', exact: true }).waitFor()
    found.push(...(await check(page, 'weather at a picked point')))
    await page.getByRole('region', { name: 'Weather at the picked point' }).getByRole('button', { name: 'Forecast', exact: true }).click()
    await page.getByRole('dialog').getByRole('region', { name: 'Forecast' }).waitFor()
    found.push(...(await check(page, 'weather at a picked point: more')))
    await page.keyboard.press('Escape')
    // the owner's home harbour from the popup (offered while none is set): the confirmation, cancelled
    await page.getByRole('region', { name: 'Weather at the picked point' }).getByRole('button', { name: /home harbour/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).waitFor()
    found.push(...(await check(page, 'home harbour from the map: confirm')))
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
    await page.keyboard.press('Escape')
    await page.goto(`${base}/tracks`)
    await page.locator('.track-card').first().waitFor()
    found.push(...(await check(page, 'tracks')))
    await page.getByRole('searchbox', { name: 'Search tracks by place' }).fill('xyz-nowhere')
    await page.getByText(/No tracks at/).waitFor()
    found.push(...(await check(page, 'track search')))
    await page.getByRole('searchbox', { name: 'Search tracks by place' }).fill('')
    await page.locator('.track-card').first().click()
    await page.getByRole('heading', { level: 1 }).waitFor()
    found.push(...(await check(page, 'track')))
    // planned routes: the track saved as one, the list, the import dialog
    const trackUrl = page.url()
    await page.getByRole('button', { name: 'Save as route' }).click()
    await page.getByRole('dialog').waitFor()
    found.push(...(await check(page, 'save as route')))
    await page.getByRole('dialog').getByRole('button', { name: 'Save as route' }).click()
    await page.waitForURL(/\/routes\/\d+$/)
    await page.getByRole('button', { name: 'Delete route' }).waitFor()
    found.push(...(await check(page, 'route'))) // the history tab, open first
    await page.getByRole('tab', { name: 'Weather' }).click()
    await page.getByText(/^Arrives/).waitFor() // the weather along the route (0.16)
    found.push(...(await check(page, 'route weather')))
    // the best departures opened (2026-12-19): the windows and the strip
    await page.getByRole('button', { name: 'Best departures' }).click()
    await page.locator('.departure-strip').waitFor()
    found.push(...(await check(page, 'best departures')))
    await page.goto(`${base}/routes`)
    await page.locator('.track-card').first().waitFor()
    found.push(...(await check(page, 'routes')))
    // drawing a route and changing one
    await page.goto(`${base}/routes/new`)
    const drawMap = page.locator('.boat-map-canvas canvas')
    const drawBox = (await drawMap.boundingBox())!
    await page.getByText('Tap the map where the route starts.').waitFor()
    await drawMap.click({ position: { x: drawBox.width * 0.3, y: drawBox.height * 0.6 } })
    await drawMap.click({ position: { x: drawBox.width * 0.6, y: drawBox.height * 0.4 } })
    // the points' list as the keyboard shows it, and the selected point's bin on the map
    await page.getByRole('button', { name: 'Point 1', exact: true }).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Delete point 1' }).waitFor()
    found.push(...(await check(page, 'drawing a route')))
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('dialog').waitFor()
    found.push(...(await check(page, 'drawing a route: discard?')))
    await page.getByRole('button', { name: 'Discard' }).click()
    await page.waitForURL(/\/routes$/)
    // a trip planned from that route: its legs, a gap, the picker and the order
    const { routes } = await (await page.request.get(`/api/v1${base}/routes`)).json()
    const origin = { origin: baseURL! }
    const planned = await (
      await page.request.post(`/api/v1${base}/trips`, {
        headers: origin,
        data: { title: 'Planned', start: new Date(Date.now() + 864e5).toISOString(), end: new Date(Date.now() + 9 * 864e5).toISOString() },
      })
    ).json()
    await page.request.put(`/api/v1${base}/trips/${planned.id}/legs`, {
      headers: origin,
      data: { legs: [false, false].map((reverse) => ({ routeId: routes[0].id, reverse })) },
    })
    await page.goto(`${base}/trips/${planned.id}`)
    await page.getByText('Best window').waitFor()
    found.push(...(await check(page, 'planned trip')))
    await page.getByRole('button', { name: 'Add leg' }).click()
    await page.getByRole('dialog').getByRole('listitem').first().waitFor()
    found.push(...(await check(page, 'add leg')))
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Edit order' }).click()
    found.push(...(await check(page, 'edit legs')))
    await page.keyboard.press('Escape')
    await page.request.delete(`/api/v1${base}/trips/${planned.id}`, { headers: origin })
    await page.goto(`${base}/routes`)
    await page.locator('.track-card').first().waitFor()
    await page.getByRole('button', { name: 'Import' }).click()
    await page.getByRole('dialog').getByLabel('Choose a file').setInputFiles({
      name: 'plan.gpx',
      mimeType: 'application/gpx+xml',
      buffer: Buffer.from('<gpx creator="x"><rte><rtept lat="54.33" lon="10.15"/><rtept lat="54.4" lon="10.22"/></rte></gpx>'),
    })
    await page.getByText('1 route in this file').waitFor()
    found.push(...(await check(page, 'route import')))
    await page.goto(trackUrl)
    // trim or split: both modes, nothing saved
    await page.getByRole('link', { name: 'Trim or split' }).click()
    await page.getByRole('slider', { name: /^Start/ }).waitFor()
    found.push(...(await check(page, 'trim')))
    await page.getByRole('tab', { name: 'Split' }).click()
    found.push(...(await check(page, 'split')))
    await page.goBack()
    await page.getByRole('heading', { level: 1 }).waitFor()
    await page.getByRole('button', { name: 'Share' }).click()
    found.push(...(await check(page, 'share dialog')))
    // one link per track: the light run made it already
    const create = page.getByRole('button', { name: 'Create link' })
    if (await create.count()) await create.click()
    const url = await page.getByRole('textbox', { name: 'Public link' }).inputValue()
    found.push(...(await check(page, 'share dialog with link')))
    await page.keyboard.press('Escape')

    // the replay of that track, paused and while it plays
    await page.getByRole('link', { name: 'Replay' }).click()
    await page.getByRole('button', { name: 'Play' }).waitFor()
    found.push(...(await check(page, 'replay')))
    await page.getByRole('button', { name: 'Play' }).click()
    await page.waitForTimeout(1000)
    found.push(...(await check(page, 'replay playing')))
    await page.getByRole('button', { name: 'Download video' }).click()
    await page.getByRole('dialog').getByLabel('Length').selectOption('custom')
    found.push(...(await check(page, 'video dialog')))
    await page.keyboard.press('Escape')

    await page.goto(`${base}/trips`)
    found.push(...(await check(page, 'trips')))
    await page.goto(`${base}/stats?year=all`)
    await page.getByRole('region', { name: 'Records' }).waitFor()
    await page.locator('.stats-pin').first().waitFor()
    found.push(...(await check(page, 'statistics')))
    await page.getByRole('tab', { name: 'Polar diagram' }).click()
    await page.getByRole('region', { name: 'Polar diagram' }).getByText(/engine detection|polar|intervals/i).first().waitFor()
    found.push(...(await check(page, 'polar diagram')))
    await page.goto(`${base}/trips`)
    await page.getByRole('button', { name: 'New trip' }).click()
    found.push(...(await check(page, 'new trip dialog')))
    await page.getByRole('dialog').getByLabel('Title').fill(`A11y ${theme}`)
    await page.getByRole('dialog').getByRole('button', { name: 'Create trip' }).click()
    await page.getByRole('heading', { name: `A11y ${theme}`, level: 1 }).waitFor()
    found.push(...(await check(page, 'trip')))

    await page.goto(`${base}/imports`)
    found.push(...(await check(page, 'imports')))
    await page.goto('/settings')
    found.push(...(await check(page, 'settings')))
    await page.getByRole('button', { name: 'Edit details' }).click()
    found.push(...(await check(page, 'boat details dialog')))
    await page.getByRole('dialog').getByLabel('Model').fill(`A11y ${theme}`)
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    // the boat line and its details on the dashboard
    await page.goto(base)
    await page.getByRole('button', { name: /^About / }).click()
    found.push(...(await check(page, 'boat info dialog')))
    await page.keyboard.press('Escape')
    await page.goto('/settings?tab=connections')
    await page.getByRole('region', { name: 'Widget and Apple Watch' }).waitFor()
    found.push(...(await check(page, 'settings: connections')))
    // phones: switch dialog, the card, connect dialog, the new phone's setup; then back to the plugin
    await page.getByRole('button', { name: 'Change how the boat records' }).first().click()
    await page.getByRole('dialog').getByRole('radio', { name: 'Phones', exact: true }).click()
    found.push(...(await check(page, 'switch source dialog')))
    await page.getByRole('dialog').getByRole('button', { name: 'Switch' }).click()
    await page.getByRole('button', { name: 'Connect a phone' }).click()
    found.push(...(await check(page, 'connect phone dialog')))
    await page.getByRole('dialog').getByLabel('Name of the phone').fill(`A11y ${theme}`)
    await page.getByRole('dialog').getByRole('button', { name: 'Connect' }).click()
    await page.getByRole('textbox', { name: 'Server URL' }).waitFor()
    found.push(...(await check(page, 'phone setup')))
    await page.getByRole('button', { name: 'Change how the boat records' }).first().click()
    await page.getByRole('dialog').getByRole('radio', { name: 'Signal K plugin', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Switch' }).click()
    await page.getByRole('region', { name: 'API key' }).first().waitFor()
    await page.getByRole('tab', { name: 'Instruments' }).click()
    await page.getByRole('region', { name: 'What the boat sends' }).getByText(/From the last|Nothing received yet/).waitFor()
    found.push(...(await check(page, 'settings: instruments')))
    await page.getByRole('tab', { name: 'Notifications' }).click()
    await page.getByRole('region', { name: 'Weather warnings' }).getByLabel('Gusts from').waitFor()
    found.push(...(await check(page, 'settings: notifications')))
    await page.getByRole('button', { name: 'Get notifications' }).click()
    await page.getByRole('dialog', { name: 'Notifications' }).waitFor()
    found.push(...(await check(page, 'notifications dialog (bell)')))
    await page.keyboard.press('Escape')
    await page.getByRole('tab', { name: 'Account' }).click()
    found.push(...(await check(page, 'settings: account')))
    await page.getByRole('region', { name: 'Account' }).getByRole('button', { name: 'Change password' }).click()
    found.push(...(await check(page, 'password dialog')))
    await page.keyboard.press('Escape')
    // crew: the page, invite dialog, the link, the open invite in the list
    await page.goto(`${base}/crew`)
    found.push(...(await check(page, 'crew')))
    await page.getByRole('button', { name: 'Invite someone' }).click()
    found.push(...(await check(page, 'invite dialog')))
    await page.getByRole('dialog').getByLabel('For whom (optional)').fill(`A11y ${theme}`)
    await page.getByRole('dialog').getByRole('button', { name: 'Create link' }).click()
    const inviteUrl = await page.getByRole('dialog').getByRole('textbox', { name: 'Invite link' }).inputValue()
    found.push(...(await check(page, 'invite link')))
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
    await page.getByText(`Invite for A11y ${theme}`).waitFor()
    found.push(...(await check(page, 'crew with an open invite')))
    await page.goto('/shares')
    found.push(...(await check(page, 'shared links')))
    await page.getByRole('button', { name: /menu for/i }).click()
    found.push(...(await check(page, 'account menu')))

    // the public page, as a visitor
    const context = await browser.newContext()
    const visitor = await context.newPage()
    await stubMapHosts(visitor)
    await visitor.addInitScript((t) => localStorage.setItem('tellwind.theme', t), theme)
    await visitor.goto(baseURL + new URL(url).pathname)
    await visitor.getByRole('heading', { level: 1 }).waitFor()
    found.push(...(await check(visitor, 'public share page')))
    await visitor.getByRole('button', { name: /^Units:/ }).click()
    await visitor.getByRole('group', { name: 'Units' }).waitFor()
    found.push(...(await check(visitor, 'share page units menu')))
    await visitor.goto(baseURL + new URL(inviteUrl).pathname)
    await visitor.getByRole('heading', { name: 'Join the crew' }).waitFor()
    found.push(...(await check(visitor, 'invite page')))
    await context.close()

    expect(found, JSON.stringify(found, null, 2)).toEqual([])
  })
}

test('keyboard only: log in, skip to content, account menu, open a track, share dialog', async ({ page }) => {
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').focus()
  await page.keyboard.type(E2E.username)
  await page.keyboard.press('Tab')
  await page.keyboard.type(E2E.password)
  await page.keyboard.press('Enter')
  await page.waitForURL(/\/boats\//)

  const { boats } = await (await page.request.get('/api/v1/boats')).json()
  const boat = boats.find((b: { signalkId: string | null }) => b.signalkId === boatId)
  await page.goto(`/boats/${boat.id}/tracks`)
  await page.locator('.track-card').first().waitFor()

  // the first Tab reaches the skip link; Enter moves focus to the page content
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('#main')).toBeFocused()

  // account menu: opens with Enter, closes with Escape
  await page.getByRole('button', { name: /menu for/i }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('link', { name: 'Shared links' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('link', { name: 'Shared links' })).toBeHidden()

  // a track card opens with Enter
  await page.locator('.track-card').first().focus()
  await page.keyboard.press('Enter')
  await page.waitForURL(/\/tracks\/\d+$/)

  // the share dialog: Enter opens it, focus stays inside, Escape closes it and focus returns
  const share = page.getByRole('button', { name: 'Share' })
  await share.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Share this track' })
  await expect(dialog).toBeVisible()
  // the page behind is inert: Tab cycles through the dialog (and the browser's own toolbar, where
  // the document reports <body> as focused), never onto a control of the page
  const seen = new Set<string>()
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    const where = await dialog.evaluate((d) => {
      const a = document.activeElement
      return !a || a === document.body ? 'browser' : d.contains(a) ? `dialog:${a.tagName}:${a.textContent?.trim().slice(0, 20)}` : `page:${a.outerHTML.slice(0, 80)}`
    })
    expect(where).not.toMatch(/^page:/)
    seen.add(where)
  }
  expect([...seen].filter((w) => w.startsWith('dialog:')).length).toBeGreaterThan(2)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(share).toBeFocused()
})
