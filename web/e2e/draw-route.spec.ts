import { expect, test, type Page } from '@playwright/test'
import { E2E } from './data.ts'
import { stubMapHosts } from './map-stub.ts'

/** One finger, as the browser sends it: Playwright itself only taps. */
async function finger(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
  await send('touchStart', from)
  for (let i = 1; i <= 6; i++) await send('touchMove', { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 })
  await send('touchEnd')
  await cdp.detach()
}

test('draw a route, change it, save the change as a new one', async ({ page, baseURL }, info) => {
  const touch = info.project.name === 'phone'
  const shot = async (name: string) => {
    if (process.env.DRAW_SHOT) await page.screenshot({ path: `${process.env.DRAW_SHOT}-${info.project.name}-${name}.png` })
  }
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const boat = new URL(page.url()).pathname.split('/')[2]!
  const api = `/api/v1/boats/${boat}`
  const headers = { origin: baseURL! }
  type Route = { id: string; geometry: { coordinates: number[][] } }
  const routeAt = async (id: string) => (await (await page.request.get(`${api}/routes/${id}`)).json()) as Route
  const idNow = async () => {
    await page.waitForURL(/\/routes\/\d+$/)
    return new URL(page.url()).pathname.split('/').at(-1)!
  }
  // both drawings begin at the same view, whatever tests ran before
  expect((await page.request.put(`${api}/home`, { headers, data: { latitude: 54.35, longitude: 10.15 } })).ok()).toBe(true)
  const made: string[] = []

  const open = async () => {
    await page.goto(`/boats/${boat}/routes`)
    await page.getByRole('link', { name: 'Create a route' }).click()
    const canvas = page.locator('.boat-map-canvas canvas')
    await expect(canvas).toBeVisible()
    await expect(page.locator('.map-pin, .map-boat').first()).toBeVisible()
    await page.waitForTimeout(500) // the map's size and its first fit
    const box = (await canvas.boundingBox())!
    return (x: number, y: number) => ({ x: Math.round(box.x + box.width * x), y: Math.round(box.y + box.height * y) })
  }
  const press = async (at: { x: number; y: number }) => {
    if (touch) await page.touchscreen.tap(at.x, at.y)
    else await page.mouse.click(at.x, at.y)
  }
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    if (touch) {
      await finger(page, from, to)
      await page.waitForTimeout(600) // a tap right after it would be the browser's own click
      return
    }
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 6 })
    await page.mouse.up()
  }
  const points = (n: number) => expect(page.getByRole('status').filter({ hasText: n === 1 ? '1 point' : `${n} points` })).toBeVisible()
  const save = page.getByRole('button', { name: 'Save', exact: true })

  try {
    const at = await open()
    if (touch) await expect(page.locator('.boat-map-full')).toBeVisible()
    await expect(save).toBeDisabled()
    // depths matter while planning: the Sea chart, whatever the other maps show
    await expect(page.getByRole('button', { name: /^Map.*: Sea chart$/ })).toBeVisible()
    await shot('1-empty')
    const [a, b, c] = [at(0.25, 0.7), at(0.4, 0.35), at(0.75, 0.3)]
    await press(a)
    await points(1)
    await press(b)
    await press(c)
    await points(3)
    await shot('2-drawn')
    // the dot half way adds one
    await press({ x: Math.round((b.x + c.x) / 2), y: Math.round((b.y + c.y) / 2) })
    await points(4)
    await expect(page.getByText('Point 3 is selected')).toBeVisible()
    await shot('3-selected')
    await page.getByRole('button', { name: 'Delete point 3' }).click()
    await points(3)
    await page.getByRole('button', { name: 'Undo' }).click()
    await points(4)
    await page.getByRole('button', { name: 'Undo' }).click()
    await points(3)
    // leaving asks
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('dialog', { name: 'Discard your changes?' }).getByRole('button', { name: 'Keep editing' }).click()
    await points(3)
    // dragging a point moves it and nothing else
    const total = await page.locator('.editor-totals').innerText()
    await drag(b, at(0.5, 0.6))
    await points(3)
    await expect(page.locator('.editor-totals')).not.toHaveText(total)
    await save.click()
    const first = await idNow()
    made.push(first)
    const drawn = (await routeAt(first)).geometry.coordinates
    expect(drawn).toHaveLength(3)
    // the moved point lies where it was let go: right of a, left of c
    expect(drawn[1]![0]).toBeGreaterThan(drawn[0]![0]!)
    expect(drawn[1]![0]).toBeLessThan(drawn[2]![0]!)

    // an end near another route's end joins it exactly
    const again = await open()
    await press({ x: a.x + 7, y: a.y + 5 })
    await press(again(0.6, 0.75))
    await points(2)
    if (touch) {
      // a finger beside the points moves the map
      await drag(again(0.8, 0.3), again(0.5, 0.35))
      await points(2)
    }
    await save.click()
    const second = await idNow()
    made.push(second)
    expect((await routeAt(second)).geometry.coordinates[0]).toEqual(drawn[0])

    // changing it in place, by keyboard: every point is in the list
    await page.getByRole('button', { name: 'Edit route' }).click()
    await expect(page).toHaveURL(/edit=1/)
    await expect(save).toBeDisabled()
    await page.getByRole('button', { name: 'Add a point after point 1' }).focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Shift+ArrowUp')
    await points(3)
    await shot('4-edit')
    await save.click()
    await expect(page).not.toHaveURL(/edit=1/)
    const changed = (await routeAt(second)).geometry.coordinates
    expect(changed).toHaveLength(3)

    // … and once more as a new route: the old one stays
    await page.getByRole('button', { name: 'Edit route' }).click()
    await page.getByRole('button', { name: 'Point 2', exact: true }).focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Delete')
    await points(2)
    await page.getByRole('button', { name: /^Save as new/ }).click()
    await expect.poll(async () => new URL(page.url()).pathname.endsWith(`/routes/${second}`)).toBe(false)
    made.push(await idNow())
    expect((await routeAt(second)).geometry.coordinates).toEqual(changed)
    expect((await routeAt(made[2]!)).geometry.coordinates).toHaveLength(2)
  } finally {
    for (const id of made) await page.request.delete(`${api}/routes/${id}`, { headers })
    await page.request.delete(`${api}/home`, { headers })
  }
})

// the e2e server reads the test tiles (server/test/fixtures/seamap), never the internet
test('bridges and locks along the line while it is drawn', async ({ page, baseURL }, info) => {
  const phone = info.project.name === 'phone'
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const boat = new URL(page.url()).pathname.split('/')[2]!
  const api = `/api/v1/boats/${boat}/routes`
  const headers = { origin: baseURL! }
  // past the bridge at Kornwerderzand, not yet in its lock
  const drawn = await page.request.post(`${api}/drawn`, { headers, data: { coordinates: [[5.331, 53.084], [5.333, 53.079], [5.3358, 53.0721]] } })
  const { id } = ((await drawn.json()) as { route: { id: string } }).route
  try {
    await page.goto(`/boats/${boat}/routes/${id}?edit=1`)
    const list = page.getByRole('region', { name: 'On the way' })
    if (phone) await page.getByRole('button', { name: /^1 bridge$/ }).click()
    await expect(list.getByRole('listitem')).toHaveText([/^Kornwerderzand, brug in de A-7/])
    await expect(page.locator('.map-way-marker')).toHaveCount(1)
    // a row shows it on the map; its marker does too, and draws no point there
    await list.getByRole('button', { name: /^Kornwerderzand/ }).click()
    await expect(page.locator('.way-popup')).toContainText(/VHF 18/)
    await page.keyboard.press('Escape')
    await expect(page.locator('.way-popup')).toHaveCount(0)
    await page.locator('.map-way-marker').click()
    await expect(page.locator('.way-popup')).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: '3 points' })).toBeVisible()
    // ending north of the bridge nothing is on the way any more: only the note that depths need the boat's draft stays
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Point 3', exact: true }).focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Delete')
    await expect(page.getByRole('status').filter({ hasText: '2 points' })).toBeVisible()
    await expect(page.locator('.map-way-marker')).toHaveCount(0, { timeout: 10_000 })
    await expect(page.getByRole('region', { name: 'On the way' }).getByRole('listitem')).toHaveCount(0)
  } finally {
    await page.request.delete(`${api}/${id}`, { headers })
  }
})

// the e2e server reads the test tiles (server/test/fixtures/seascape), never the internet
test('too shallow water is marked on the route\'s page and while it is drawn', async ({ page, baseURL }, info) => {
  const phone = info.project.name === 'phone'
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const boat = new URL(page.url()).pathname.split('/')[2]!
  const api = `/api/v1/boats/${boat}`
  const headers = { origin: baseURL! }
  const { details } = (await (await page.request.get(`${api}`)).json().catch(() => ({}))) as { details?: { draft?: number | null } }
  expect((await page.request.patch(`${api}/details`, { headers, data: { draft: 1.9 } })).ok()).toBe(true)
  // over the flats of the Wadden Sea
  const drawn = await page.request.post(`${api}/routes/drawn`, { headers, data: { coordinates: [[5.33, 53.085], [5.36, 53.13], [5.39, 53.17]] } })
  const { id } = ((await drawn.json()) as { route: { id: string } }).route
  try {
    await page.goto(`/boats/${boat}/routes/${id}?tab=way`)
    const list = page.getByRole('region', { name: 'On the way' })
    // by departure (0.36.0): the simulated tide says when, so no box about the lowest tide
    // the worker looks the depths up after saving
    await expect(list).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('alert').filter({ hasText: 'Too shallow' })).toHaveCount(0)
    if (process.env.WATER_SHOT) {
      await page.screenshot({ path: `${process.env.WATER_SHOT}-way-${page.viewportSize()!.width}.png` })
      await page.goto(`/boats/${boat}/routes/${id}?plan=1`)
      await expect(page.locator('.departure-cell').first()).toBeVisible()
      await page.waitForTimeout(1500)
      await page.screenshot({ path: `${process.env.WATER_SHOT}-weather-${page.viewportSize()!.width}.png`, fullPage: true })
      await page.goto(`/boats/${boat}/routes/${id}?tab=way`)
    }
    await expect(list.getByRole('button', { name: 'Lowest tide' })).toHaveCount(0)

    await page.goto(`/boats/${boat}/routes/${id}?edit=1`)
    const summary = page.locator('.editor-way-summary')
    if (phone) await expect(summary).toBeVisible()
    else await expect(list.getByRole('button', { name: /^Too shallow/ }).first()).toBeVisible()
    // over the flats too shallow even at high water
    await expect(page.locator('.map-way-marker[data-tone="alert"]').first()).toBeVisible()
  } finally {
    await page.request.delete(`${api}/routes/${id}`, { headers })
    await page.request.patch(`${api}/details`, { headers, data: { draft: details?.draft ?? null } })
  }
})

test('a route over land says so: on its page, in the list and while it is drawn', async ({ page, baseURL }, info) => {
  const phone = info.project.name === 'phone'
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const boat = new URL(page.url()).pathname.split('/')[2]!
  const api = `/api/v1/boats/${boat}/routes`
  const headers = { origin: baseURL! }
  // straight across the Afsluitdijk
  const drawn = await page.request.post(`${api}/drawn`, { headers, data: { coordinates: [[5.345, 53.085], [5.35, 53.07], [5.345, 53.084]] } })
  const { id } = ((await drawn.json()) as { route: { id: string } }).route
  try {
    await page.goto(`/boats/${boat}/routes/${id}?tab=way`)
    const warning = page.getByRole('alert').filter({ hasText: 'of this route crosses land' })
    await expect(warning).toBeVisible({ timeout: 30_000 })
    await warning.getByRole('button', { name: 'Show' }).click()
    await expect(page.locator('.way-popup')).toContainText('Crosses land')
    await page.keyboard.press('Escape')
    await page.goto(`/boats/${boat}/routes`)
    await expect(page.getByRole('img', { name: /crosses land/ })).toBeVisible()
    // drawn back to the north of the dike it is gone
    await page.goto(`/boats/${boat}/routes/${id}?edit=1`)
    const said = phone ? page.getByRole('button', { name: /^Crosses land for/ }) : warning
    await expect(said).toBeVisible()
    await page.getByRole('button', { name: 'Point 2', exact: true }).focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Delete')
    await expect(page.getByRole('status').filter({ hasText: '2 points' })).toBeVisible()
    await expect(said).toHaveCount(0, { timeout: 10_000 })
  } finally {
    await page.request.delete(`${api}/${id}`, { headers })
  }
})

// the e2e server reads the test tiles (server/test/fixtures/seascape), never the internet
test('a route is suggested between two points, taken back with one undo, and saved', async ({ page, baseURL }, info) => {
  await stubMapHosts(page)
  await page.goto('/login')
  await page.getByLabel('Username').fill(E2E.username)
  await page.getByLabel('Password').fill(E2E.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL(/\/boats\//)
  const boat = new URL(page.url()).pathname.split('/')[2]!
  const api = `/api/v1/boats/${boat}`
  const headers = { origin: baseURL! }
  const { details } = (await (await page.request.get(`${api}`)).json().catch(() => ({}))) as { details?: { draft?: number | null } }
  expect((await page.request.patch(`${api}/details`, { headers, data: { draft: 1.9 } })).ok()).toBe(true)
  // the shallows off Enkhuizen
  expect((await page.request.put(`${api}/home`, { headers, data: { latitude: 52.72, longitude: 5.33 } })).ok()).toBe(true)
  let saved: string | null = null
  try {
    await page.goto(`/boats/${boat}/routes/new`)
    const pin = page.locator('.map-pin, .map-boat').first()
    await expect(pin).toBeVisible()
    await page.waitForTimeout(500) // the map's size and its first fit
    const box = (await page.locator('.boat-map-canvas canvas').boundingBox())!
    const press = async (dx: number, dy: number) => {
      const at = { x: Math.round(box.x + box.width / 2 + dx), y: Math.round(box.y + box.height / 2 + dy) }
      if (info.project.name === 'phone') await page.touchscreen.tap(at.x, at.y)
      else await page.mouse.click(at.x, at.y)
    }
    const suggest = page.getByRole('button', { name: 'Suggest a route' })
    await page.getByRole('button', { name: 'Automatic' }).click()
    await page.waitForTimeout(500) // the bar's new height moves the map on phones
    await press(-150, 120)
    await expect(suggest).toHaveCount(0)
    await press(150, -120)
    // by itself
    await expect(page.locator('.editor-totals', { hasText: /nm · .*min$/ })).toBeVisible({ timeout: 30_000 })
    await expect(suggest).toHaveCount(0)
    const total = page.locator('.editor-totals')
    await expect(total).not.toContainText('2 points')
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(total).toContainText('2 points')
    await expect(suggest).toBeVisible()
    await page.getByRole('button', { name: 'Redo' }).click()
    await expect(total).not.toContainText('2 points')
    // another way (2026-12-25): a point beside the line, moved there by hand, then the way through it
    const shot = async (name: string) => {
      if (process.env.DRAW_SHOT) await page.screenshot({ path: `${process.env.DRAW_SHOT}-${info.project.name}-${name}.png` })
    }
    await page.getByRole('button', { name: 'Add a point after point 1' }).focus()
    await page.keyboard.press('Enter')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowUp')
    await expect(page.getByText(/Point 2 is selected.*the ring/)).toBeVisible()
    const ring = page.locator('.map-point-through')
    await expect(ring).toBeVisible()
    await shot('through-1-moved')
    const before = await total.innerText()
    await ring.click()
    await expect(page.getByRole('button', { name: /the route has to pass it$/ })).toHaveCount(1, { timeout: 30_000 })
    await expect(ring).toHaveCount(0)
    await shot('through-2-found')
    // by keyboard: a click takes the focus off the list of points, which closes and moves the bar on phones
    await page.getByRole('button', { name: 'Undo' }).press('Enter')
    await expect(total).toHaveText(before)
    await page.getByRole('button', { name: 'Redo' }).press('Enter')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.waitForURL(/\/routes\/\d+$/)
    saved = new URL(page.url()).pathname.split('/').at(-1)!
    const kept = (await (await page.request.get(`${api}/routes/${saved}`)).json()) as { through?: number[][]; geometry: { coordinates: number[][] } }
    expect(kept.through).toHaveLength(1)
    expect(kept.geometry.coordinates).toContainEqual(kept.through![0])
    // the end moved: the way to it is worked out again by itself (owner, 2026-12-28), one undo takes only that back
    await page.goto(`/boats/${boat}/routes/${saved}?edit=1`)
    const counted = await total.innerText()
    const asked = page.waitForResponse((r) => r.url().endsWith('/routes/suggest'), { timeout: 30_000 })
    await page.getByRole('button', { name: /^Point \d+$/ }).last().press('Enter')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowDown')
    expect((await asked).ok()).toBe(true)
    await expect(page.locator('.editor-working, .map-working')).toHaveCount(0, { timeout: 30_000 })
    await expect(total).not.toHaveText(counted)
    await shot('end-moved')
    await page.getByRole('button', { name: 'Undo' }).press('Enter')
    await page.getByRole('button', { name: 'Undo' }).press('Enter')
    await expect(total).toHaveText(counted)
    // moved again: paler until its way is worked out there
    await page.goto(`/boats/${boat}/routes/${saved}?edit=1`)
    await page.getByRole('button', { name: /the route has to pass it$/ }).press('Enter')
    for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowLeft')
    await expect(page.getByRole('button', { name: /not worked out since it was moved$/ })).toHaveCount(1)
    await page.keyboard.press('Escape')
    await shot('through-3-moved-again')
  } finally {
    if (saved) await page.request.delete(`${api}/routes/${saved}`, { headers })
    await page.request.delete(`${api}/home`, { headers })
    await page.request.patch(`${api}/details`, { headers, data: { draft: details?.draft ?? null } })
  }
})
