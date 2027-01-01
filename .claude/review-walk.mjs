// The standard walk of the role reviews: every page of the web app as screenshots in each size and theme, and the UX
// agent's measurements (layout stability, wrapping, touch targets), several pages at a time. Runs once, before the roles start
// (see .claude/skills/role-review/SKILL.md). Only looks: it opens pages and switches tabs, it never saves anything.
//
//   REVIEW_DIR=review-screenshots/<date>-walk node .claude/review-walk.mjs                   every page
//   …                                            node .claude/review-walk.mjs --since v0.44.0   only what changed (review-scope.mjs)
//   …                                            node .claude/review-walk.mjs --pages dash,route [--tag home]
//   --at-once 2   pages open at the same time (more needs memory: about 4 on an idle computer)
//   --only look|stability|wraps   one part of it
//
// Writes into REVIEW_DIR: walk.md (read this first), walk.json (all numbers), NAME.png and sheets/*.jpg (many pictures on one).
// Names: <page>[-<tab>]-<phone|tablet|desktop>-<light|dark>[-full].png. REVIEW_URL as in review-browser.mjs.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'
import { done, open, settled, shot, ux } from './review-browser.mjs'
import { COMPONENT, affected, unknownPages } from './review-scope.mjs'

const { values: args } = parseArgs({
  options: { since: { type: 'string' }, pages: { type: 'string' }, tag: { type: 'string', default: '' }, 'at-once': { type: 'string', default: '2' }, only: { type: 'string' } },
})
const DIR = process.env.REVIEW_DIR
if (!DIR) throw new Error('review-walk: set REVIEW_DIR to review-screenshots/<date>-walk')
const TAG = args.tag ? `${args.tag}-` : ''
const SIZES = { phone: [375, 812], tablet: [768, 1024], desktop: [1440, 900] }
const began = Date.now()
mkdirSync(join(DIR, 'sheets'), { recursive: true })

/** The addresses of the pages, from what the review server holds. A page that has nothing to show is left out and named. */
async function addresses() {
  const page = await open()
  await page.goto('/shares') // a page of the server, for its API; not the dashboard, which takes longest
  const get = (path) => page.evaluate(async (p) => (await fetch(`/api/v1${p}`)).json(), path)
  const boat = (await get('/boats')).boats[0].id
  const at = `/boats/${boat}`
  const day = 864e5
  const [{ tracks }, { routes }, { trips }, { shares }] = await Promise.all([
    get(`${at}/tracks?from=${new Date(Date.now() - 60 * day).toISOString()}&to=${new Date(Date.now() + day).toISOString()}`),
    get(`${at}/routes`),
    get(`${at}/trips`),
    get(`${at}/shares`),
  ])
  await page.context().close()
  const track = tracks.filter((t) => t.ended).sort((a, b) => b.distance - a.distance)[0]
  const route = [...routes].sort((a, b) => Math.abs(a.distance - 55_000) - Math.abs(b.distance - 55_000))[0] // about 30 nm: a day's sail
  const trip = (state) => trips.find((t) => t.state === state)
  const link = (state) => shares.find((s) => !s.expired && s.kind === 'trip' && s.tripId === trip(state)?.id)
  const to = (x, path) => (x ? path(x) : null)
  const end = route?.end.position
  const past = link('past')
  const inTrip = past && tracks.find((t) => t.ended && t.start.ts >= trip('past').start && t.end.ts <= trip('past').end)
  return {
    login: '/login',
    dash: at,
    tracks: `${at}/tracks`,
    track: to(track, (t) => `${at}/tracks/${t.id}`),
    replay: to(track, (t) => `${at}/tracks/${t.id}/replay`),
    edit: to(track, (t) => `${at}/tracks/${t.id}/edit`),
    sail: to(end, (p) => `${at}/sail?to=${p.latitude},${p.longitude}`),
    routes: `${at}/routes`,
    'route-new': `${at}/routes/new`,
    route: to(route, (r) => `${at}/routes/${r.id}`),
    trips: `${at}/trips`,
    'trip-planned': to(trip('planned'), (t) => `${at}/trips/${t.id}`),
    'trip-now': to(trip('current'), (t) => `${at}/trips/${t.id}`),
    'trip-past': to(trip('past'), (t) => `${at}/trips/${t.id}`),
    stats: `${at}/stats`,
    imports: `${at}/imports`,
    crew: `${at}/crew`,
    shares: '/shares',
    settings: '/settings',
    'share-live': to(link('current'), (s) => `/share/${s.token}`),
    'share-past': to(past, (s) => `/share/${s.token}`),
    'share-planned': to(link('planned'), (s) => `/share/${s.token}`),
    'share-expired': to(shares.find((s) => s.expired), (s) => `/share/${s.token}`),
    'share-track': to(inTrip, (t) => `/share/${past.token}/tracks/${t.id}`),
  }
}

const stranger = (name) => name === 'login' || name.startsWith('share-')
const slug = (s) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24)

// --- in the page ---------------------------------------------------------------------------------------------------

/** Marks the page's switches (tab bars, segmented buttons, tiles, filters) and returns them. Map buttons and day and hour pickers are not switches. */
const findSwitches = () => {
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden' }
  const groups = new Set(document.querySelectorAll('[role=tablist]'))
  for (const b of document.querySelectorAll('button[aria-pressed]')) {
    const g = b.closest('[role=group], ul')
    if (g && !g.closest('.maplibregl-map, [class*="map-"], dialog')) groups.add(g)
  }
  return [...groups].flatMap((g) => {
    const buttons = [...g.querySelectorAll('[role=tab], button[aria-pressed]')].filter((b) => seen(b) && !b.disabled)
    if (buttons.length < 2 || buttons.length > 12) return []
    const kind = g.getAttribute('role') === 'tablist' ? 'tabs' : 'buttons'
    const name = g.getAttribute('aria-label') || g.className || kind
    g.dataset.walk = name
    return [{ name, kind, on: buttons.findIndex((b) => b.matches('[aria-selected=true], [aria-pressed=true]')), labels: buttons.map((b) => (b.getAttribute('aria-label') || b.textContent).trim().slice(0, 30)) }]
  })
}

const measure = ([phone, width]) => {
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('.visually-hidden') }
  const label = (e) => (e.getAttribute('aria-label') || e.textContent || e.type || '').trim().replace(/\s+/g, ' ').slice(0, 40)
  const controls = [...document.querySelectorAll('a[href], button, input, select, summary, [role=tab]')].filter(seen)
  // how far a finger may be off the middle and still hit it: the invisible frames of touch.css count
  const reach = (e) => {
    const r = e.getBoundingClientRect()
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2]
    const far = (dx, dy) => { let n = 0; while (n < 22) { const at = document.elementFromPoint(x + dx * (n + 1), y + dy * (n + 1)); if (!at || !(e.contains(at) || at.contains(e) && at.tagName === 'LABEL')) break; n++ } return n }
    return { w: Math.max(r.width, far(-1, 0) + far(1, 0)), h: Math.max(r.height, far(0, -1) + far(0, 1)) }
  }
  const before = scrollY
  const small = !phone ? [] : controls
    .filter((e) => !e.closest('.maplibregl-ctrl-attrib, .maplibregl-marker, p') && !e.getAttribute('href')?.startsWith('#') && !/checkbox|radio|range|file/.test(e.type ?? ''))
    .filter((e) => { const r = e.getBoundingClientRect(); return r.height < 43 || r.width < 36 })
    .flatMap((e) => { e.scrollIntoView({ block: 'center' }); const { w, h } = reach(e); return h < 42 || w < 36 ? [`${label(e)} ${Math.round(w)}×${Math.round(h)}`] : [] })
  scrollTo(0, before)
  const root = document.scrollingElement
  return { wider: root.scrollWidth - width, height: root.scrollHeight, controls: controls.length, small: [...new Set(small)] }
}

/** Short texts that run over two lines or are cut off. */
const wrapped = () => {
  const sel = 'button, [role=tab], td, th, dt, h1, a.back-link, [class*=badge], [class*=pill], [class*=chip], [class*=tile] *, [class*=row-title], [class*=row] strong, nav a'
  const found = [...document.querySelectorAll(sel)].flatMap((e) => {
    const box = e.getBoundingClientRect()
    const text = e.textContent.trim()
    if (box.width <= 1 || !text || text.length > 60 || e.closest('.visually-hidden') || [...e.children].some((c) => c.tagName !== 'svg' && e.tagName !== 'BUTTON') || e.querySelector('br')) return []
    const range = document.createRange()
    const lines = [...e.childNodes].filter((n) => n.nodeType === 3).flatMap((n) => (range.selectNodeContents(n), [...range.getClientRects()]))
    const mid = lines.filter((r) => r.width > 1).map((r) => (r.top + r.bottom) / 2)
    const cut = e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow === 'ellipsis'
    const two = [...e.children].every((c) => c.tagName === 'svg') && mid.length > 1 && Math.max(...mid) - Math.min(...mid) > 12
    return cut || two ? [`${cut ? 'cut' : 'two lines'}: ${text}`] : []
  })
  return [...new Set(found)]
}

// --- jobs ----------------------------------------------------------------------------------------------------------

const results = { looks: [], switches: [], wraps: [], problems: [] }

async function go(page, job) {
  const problem = (what) => results.problems.push({ page: job.name, size: job.size, theme: job.theme, what: String(what).slice(0, 220) })
  page.problem = problem
  await page.goto(job.url)
  const why = await settled(page)
  if (why) problem(`not ready after 12 s: ${why}`)
}

const button = (page, name, i) => page.locator(`[data-walk="${CSS_escape(name)}"]`).first().locator('[role=tab], button[aria-pressed]').filter({ visible: true }).and(page.locator(':enabled')).nth(i)
const CSS_escape = (s) => s.replace(/["\\]/g, '\\$&')

/** Screenshots: the first view, the whole page, and each tab of the page's tab bars. */
async function look(page, job) {
  await go(page, job)
  const file = (tab, full) => `${TAG}${job.name}${tab ? `-${slug(tab)}` : ''}-${job.size}-${job.theme}${full ? '-full' : ''}`
  const files = []
  const take = async (tab, full) => files.push(basename(await shot(page, file(tab, full), full ? { fullPage: true } : {})))
  await take('', false)
  const bars = (await page.evaluate(findSwitches)).filter((s) => s.kind === 'tabs')
  const numbers = { ...(await page.evaluate(measure, [job.size === 'phone', job.width])) }
  await take('', true)
  const tabs = []
  const result = { page: job.name, size: job.size, theme: job.theme, files, tabs, ...numbers }
  results.looks.push(result) // now: a tab that fails must not lose the rest
  for (const bar of bars) {
    for (const [i, label] of bar.labels.entries()) {
      if (i === bar.on) continue
      await page.evaluate(findSwitches)
      await button(page, bar.name, i).click()
      const why = await settled(page)
      if (why) page.problem(`tab ${label} not ready after 12 s: ${why}`)
      const n = await page.evaluate(measure, [job.size === 'phone', job.width])
      tabs.push(label)
      result.wider = Math.max(result.wider, n.wider)
      result.small = [...new Set([...result.small, ...n.small])]
      await take(label, true)
    }
  }
}

/**
 * Layout stability (ux-designer.md, 1 to 3): every option of every switch is clicked for real with the control at the top, in
 * the middle and with the page scrolled to its end; the longest option is followed by the shortest. Only what moved is kept.
 */
async function stability(page, job) {
  await go(page, job)
  await ux(page)
  const wide = job.size === 'desktop' && /^(dash|track|route)$/.test(job.name)
  const walked = new Set()
  const todo = (await page.evaluate(findSwitches)).map((s) => ({ ...s, in: '' }))
  while (todo.length) {
    const s = todo.shift()
    if (walked.has(s.name)) continue
    walked.add(s.name)
    const anchor = `[data-walk="${CSS_escape(s.name)}"]`
    const snap = () =>
      page.evaluate((a) => {
        const e = document.querySelector(a)
        if (!e) return null
        const panel = e.getAttribute('role') === 'tablist' ? e.parentElement.querySelector('[role=tabpanel] > *') : null
        let next = panel ?? e.nextElementSibling
        for (let p = e; !next && p.parentElement && p !== document.body; p = p.parentElement) next = p.nextElementSibling
        const r = __ux.snap(a)
        return { ...r, gap: next ? Math.round(next.getBoundingClientRect().top - e.getBoundingClientRect().bottom) : null, wrappedRow: new Set([...e.querySelectorAll('[role=tab], button[aria-pressed]')].map((b) => Math.round(b.getBoundingClientRect().top))).size }
      }, anchor)
    const moved = []
    const once = []
    const rows = []
    let last = s.on
    // a live page also moves by itself: what moved counts only when the same click, from the same option, moves it again
    const click = async (i, mode) => {
      const from = last
      const first = await press(i, mode)
      last = i
      if (!first?.moved.length || from < 0 || from === i) return first?.after
      await press(from, mode)
      const again = await press(i, mode)
      if (again?.moved.length) moved.push(...again.moved)
      else once.push(...first.moved)
      return (again ?? first).after
    }
    const press = async (i, mode) => {
      const moved = []
      await page.evaluate(findSwitches)
      if (!(await page.locator(anchor).count())) return null
      const b = button(page, s.name, i)
      if (!(await b.count())) return null
      await page.evaluate(([a, m]) => {
        const e = document.querySelector(a)
        if (m === 'top') { __ux.scroller(e).scrollTop = 0; scrollTo(0, 0) }
        else if (m === 'middle') e.scrollIntoView({ block: 'center' })
        else __ux.toEnd(a)
      }, [anchor, mode])
      // out of view or under a bar: only as far back as it takes
      const hidden = () => b.evaluate((e) => { const r = e.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !at || !e.contains(at) })
      if (await hidden()) await b.evaluate((e) => e.scrollIntoView({ block: 'center' }))
      if (await hidden()) { moved.push(`${s.labels[i]}: covered by something, not clicked (${mode})`); return { moved, after: null } }
      const before = await snap()
      const box = await b.boundingBox()
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      const why = await settled(page, { quiet: 250, map: false })
      if (why) page.problem(`${s.name} → ${s.labels[i]} not ready after 12 s: ${why}`)
      await page.evaluate(findSwitches)
      const after = await snap()
      if (!before || !after) return null
      const d = { anchor: after.anchorY - before.anchorY, scroll: after.scrollTop - before.scrollTop, window: after.windowY - before.windowY }
      if (Object.values(d).some((v) => Math.abs(v) > 1)) moved.push(`${s.labels[i]} (${mode}): control ${before.anchorY} → ${after.anchorY} px, scrolled ${d.scroll || d.window} px`)
      if (wide && after.pageTaller > 0) moved.push(`${s.labels[i]} (${mode}): window scrolls ${after.pageTaller} px past the panel`)
      return { moved, after }
    }
    for (const i of s.labels.keys()) {
      const r = await click(i, 'top')
      if (!r) continue
      rows.push({ i, height: r.scrollMax, gap: r.gap })
      // a tab may hold switches of its own
      if (s.kind === 'tabs') {
        for (const inner of await page.evaluate(findSwitches)) {
          if (walked.has(inner.name) || todo.some((t) => t.name === inner.name)) continue
          todo.push({ ...inner, in: s.name, tab: i })
        }
      }
    }
    const byHeight = [...rows].sort((a, b) => b.height - a.height).map((r) => r.i)
    const order = byHeight.length > 1 ? [byHeight[0], byHeight.at(-1), ...byHeight.slice(1, -1), byHeight[0]] : []
    for (const mode of ['middle', 'end']) for (const i of order) await click(i, mode)
    const gaps = rows.map((r) => r.gap).filter((g) => g !== null)
    const uneven = gaps.length && Math.max(...gaps) - Math.min(...gaps) > 2 ? rows.map((r) => `${s.labels[r.i]} ${r.gap}`).join(', ') : ''
    results.switches.push({ page: job.name, size: job.size, switch: s.name, in: s.in, options: s.labels, measured: rows.length, moved: [...new Set(moved)], once: [...new Set(once)], gaps: uneven })
    // back to where the next one is
    const next = todo[0]
    if (next?.in) {
      await page.evaluate(findSwitches)
      if (await page.locator(`[data-walk="${CSS_escape(next.in)}"]`).count()) await button(page, next.in, next.tab).click()
      await settled(page)
    }
  }
}

/** One line where one line is meant, at 360 and 375 px, in every tab. */
async function wraps(page, job) {
  await go(page, job)
  const result = { page: job.name, width: job.width, found: await page.evaluate(wrapped) }
  results.wraps.push(result)
  for (const bar of (await page.evaluate(findSwitches)).filter((s) => s.kind === 'tabs')) {
    for (const i of bar.labels.keys()) {
      if (i === bar.on) continue
      await page.evaluate(findSwitches)
      await button(page, bar.name, i).click()
      await settled(page)
      result.found = [...new Set([...result.found, ...(await page.evaluate(wrapped))])]
    }
  }
}

// --- the walk ------------------------------------------------------------------------------------------------------

const urls = await addresses()
const scope = args.since ? affected(args.since) : null
const wanted = args.pages?.split(',').map((s) => s.trim())
for (const n of wanted ?? []) if (!(n in COMPONENT)) throw new Error(`no page ${n}; pages: ${Object.keys(COMPONENT).join(', ')}`)
const level = (n) => (wanted ? (wanted.includes(n) ? 'full' : null) : scope ? (scope.pages[n]?.level ?? null) : 'full')
const nothing = Object.keys(COMPONENT).filter((n) => level(n) && !urls[n])

const jobs = []
for (const [name, url] of Object.entries(urls)) {
  const l = url && level(name)
  if (!l) continue
  for (const [size, [width, height]] of Object.entries(SIZES)) {
    for (const theme of ['light', 'dark']) {
      if (l === 'glance' && (size !== 'phone' || theme !== 'light')) continue
      jobs.push({ run: look, name, url, size, width, height, theme })
    }
  }
  if (l === 'glance') continue
  for (const size of ['phone', 'desktop']) jobs.push({ run: stability, name, url, size, width: SIZES[size][0], height: SIZES[size][1], theme: 'light' })
  for (const width of [360, 375]) jobs.push({ run: wraps, name, url, size: 'phone', width, height: 812, theme: 'light' })
}
if (args.only) jobs.splice(0, jobs.length, ...jobs.filter((j) => j.run.name === args.only))
const total = jobs.length
// the long ones first, so that none is left running alone at the end
const weight = (j) => (j.run === stability ? 100 : 0) + (/^(dash|route|track|share-live|settings)$/.test(j.name) ? 10 : 0)
jobs.sort((a, b) => weight(b) - weight(a))

async function worker() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const how = { width: job.width, height: job.height, touch: job.size !== 'desktop', theme: job.theme, login: !stranger(job.name) }
    const page = await open(how).catch(() => open(how))
    page.setDefaultTimeout(8000)
    page.on('pageerror', (e) => page.problem?.(`error in the page: ${e.message}`))
    page.on('response', (r) => r.status() >= 400 && !(job.name === 'share-expired' || job.name === 'login') && r.url().includes('/api/') && page.problem?.(`${r.status()} ${new URL(r.url()).pathname}`))
    page.on('request', (r) => r.method() !== 'GET' && r.method() !== 'HEAD' && /\/api\/(?!.*\/drawn\/)/.test(r.url()) /* drawn/way and drawn/weather only calculate */ && page.problem?.(`sent ${r.method()} ${new URL(r.url()).pathname}`))
    const t = Date.now()
    try {
      await job.run(page, job)
    } catch (e) {
      results.problems.push({ page: job.name, size: job.size, theme: job.theme, what: `${job.run.name} stopped: ${String(e.message).split('\n')[0]}`, stopped: true })
    }
    job.ms = Date.now() - t
    times.push(job)
    console.log(`${Math.round((Date.now() - began) / 1000)} s  ${times.length}/${total}  ${job.run.name} ${job.name} ${job.size} ${job.theme}  ${(job.ms / 1000).toFixed(1)} s`)
    await page.context().close()
  }
}
const times = []
await Promise.all(Array.from({ length: Math.max(1, Number(args['at-once']) || 2) }, worker))

/** Many first views on one picture: quicker to look over than each of them. */
async function sheets() {
  const made = []
  const page = await open({ width: 1600, height: 900, login: false })
  for (const size of Object.keys(SIZES)) {
    for (const theme of ['light', 'dark']) {
      const looks = results.looks.filter((l) => l.size === size && l.theme === theme).sort((a, b) => Object.keys(urls).indexOf(a.page) - Object.keys(urls).indexOf(b.page))
      const [per, width] = size === 'desktop' ? [6, 780] : size === 'tablet' ? [8, 385] : [10, 300]
      for (let i = 0; i < looks.length; i += per) {
        const cells = looks.slice(i, i + per).map((l) => `<figure><figcaption>${l.page}</figcaption><img width="${width}" src="data:image/png;base64,${readFileSync(join(DIR, l.files[0])).toString('base64')}"></figure>`)
        await page.setContent(`<style>body{margin:8px;background:#999;font:bold 18px sans-serif;display:flex;flex-wrap:wrap;gap:12px}figure{margin:0}</style>${cells.join('')}`)
        await page.waitForFunction(() => [...document.images].every((m) => m.complete))
        const path = `sheets/${TAG}${size}-${theme}-${i / per + 1}.jpg`
        await page.screenshot({ path: join(DIR, path), fullPage: true, type: 'jpeg', quality: 80 })
        made.push(path)
      }
    }
  }
  return made
}
const sheetFiles = await sheets().catch((e) => (results.problems.push({ page: 'contact sheets', size: '', theme: '', what: String(e.message).split('\n')[0] }), []))
await done()

// --- the report ----------------------------------------------------------------------------------------------------

const order = (a, b) => Object.keys(urls).indexOf(a.page) - Object.keys(urls).indexOf(b.page)
for (const list of Object.values(results)) list.sort(order)
const walkedPages = Object.keys(urls).filter((n) => times.some((t) => t.name === n))
const md = []
const list = (title, lines, part) => md.push('', `## ${title}`, ...(part && !times.some((t) => t.run.name === part) ? ['Not measured.'] : lines.length ? lines.map((l) => `- ${l}`) : ['None.']))
md.push(
  `# Standard walk${args.tag ? ` (${args.tag})` : ''}`,
  `${walkedPages.length} pages, ${results.looks.flatMap((l) => l.files).length} screenshots, ${total} jobs in ${Math.round((Date.now() - began) / 1000)} s. ${scope ? `Only what changed since ${args.since}.` : wanted ? 'Only the pages asked for.' : 'Every page.'}`,
  'Measured by a script: check a number in the app before it becomes a finding. All numbers are in walk.json.',
  '',
  '## Coverage',
  '| Page | Walked | Tabs | Screenshots | Stability | Why |',
  '|---|---|---|---|---|---|',
)
for (const n of walkedPages) {
  const looks = results.looks.filter((l) => l.page === n)
  const sw = results.switches.filter((s) => s.page === n)
  const full = level(n) === 'full'
  const broken = results.problems.some((p) => p.page === n && p.stopped)
  md.push(
    `| ${n} | ${looks.length ? (full ? 'phone, tablet, desktop; light, dark' : 'phone light only') : 'no screenshots'}${broken ? ' (a part stopped, see Problems)' : ''} | ${[...new Set(looks.flatMap((l) => l.tabs))].join(', ')} | \`${TAG}${n}-*\` | ${!full || !times.some((t) => t.name === n && t.run === stability) ? 'not measured' : sw.length ? `${new Set(sw.map((s) => s.switch)).size} switches` : 'no switches'} | ${scope ? scope.pages[n].why.slice(0, 4).join(', ') + (scope.pages[n].why.length > 4 ? ' …' : '') : ''} |`,
  )
}
const skipped = [...(scope?.untouched ?? []), ...(wanted ? Object.keys(COMPONENT).filter((n) => !wanted.includes(n)) : [])]
if (skipped.length) md.push('', `Not walked, not in this scope: ${skipped.join(', ')}.`)
if (nothing.length) md.push('', `Not walked, the review server has nothing to show there: ${nothing.join(', ')}.`)
const unknown = unknownPages()
if (unknown.length) md.push('', `**New pages this walk does not know yet** (add them to review-scope.mjs and review-walk.mjs): ${unknown.join(', ')}.`)
md.push('', 'Never walked: setup page, invite page, dialogs and menus, hover and focus, the longest texts of en.ts, the keyboard. Those are for the role.')
const problems = new Map()
for (const p of results.problems) {
  const k = `${p.page}: ${p.what}`
  problems.set(k, [...(problems.get(k) ?? []), `${p.size} ${p.theme}`])
}
list('Problems while walking', [...problems].map(([k, v]) => `${k} (${[...new Set(v)].join(', ')})`))
list('Switches that move the page', results.switches.flatMap((s) => s.moved.map((m) => `${s.page} ${s.size}, ${s.switch}: ${m}`)), 'stability')
const once = results.switches.reduce((n, s) => n + s.once.length, 0)
if (once) md.push('', `${once} more moved the page once but not when repeated (a live page moves by itself): \`once\` in walk.json.`)
list('Switches with an uneven gap below (px per option)', results.switches.filter((s) => s.gaps).map((s) => `${s.page} ${s.size}, ${s.switch}: ${s.gaps}`), 'stability')
list('Wider than the screen', results.looks.filter((l) => l.wider > 0).map((l) => `${l.page} ${l.size} ${l.theme}: ${l.wider} px`), 'look')
list('Text on two lines or cut off', results.wraps.filter((w) => w.found.length).map((w) => `${w.page} at ${w.width} px: ${w.found.join(' · ')}`), 'wraps')
const smallOn = results.looks.filter((l) => l.size === 'phone' && l.theme === 'light' && l.small.length)
const often = (x) => smallOn.length > 5 && smallOn.filter((l) => l.small.includes(x)).length > smallOn.length / 3 // the map's buttons: once, not per page
const everywhere = [...new Set(smallOn.flatMap((l) => l.small.filter(often)))]
list(
  'Touch targets under 42 px high or 36 px wide, invisible frames counted (phone)',
  [...(everywhere.length ? [`on many pages: ${everywhere.join(' · ')}`] : []), ...smallOn.map((l) => ({ page: l.page, small: l.small.filter((x) => !often(x)) })).filter((l) => l.small.length).map((l) => `${l.page}: ${l.small.join(' · ')}`)],
  'look',
)
list('Contact sheets', sheetFiles)
writeFileSync(join(DIR, `${TAG}walk.md`), md.join('\n') + '\n')
writeFileSync(join(DIR, `${TAG}walk.json`), JSON.stringify({ args, pages: urls, scope, ...results, times: times.map((t) => ({ run: t.run.name, page: t.name, size: t.size, theme: t.theme, ms: t.ms })) }, null, 1))
console.log(`${join(DIR, `${TAG}walk.md`)}: ${walkedPages.length} pages, ${total} jobs, ${Math.round((Date.now() - began) / 1000)} s, ${results.problems.length} problems`)
