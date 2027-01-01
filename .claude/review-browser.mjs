// Playwright fallback for the browser roles of /role-review when the built-in browser tools are missing (e.g. in an
// editor session): see "Browser" in .claude/review-rules.md. Only for the review server (`npm run review:env`),
// simulator data only. A role writes a short script that imports this file by its absolute path and runs it with node:
//
//   import { open, settled, shot, ux, done } from '<repo>/.claude/review-browser.mjs'
//   const page = await open({ width: 375, height: 812 })           // logged in as the reviewer; { login: false } for share links
//   await page.goto('/boats/1/routes'); await settled(page)         // paths go to the review server; settled = loaded and drawn
//   await shot(page, '01-routes-phone-light')                       // → review-screenshots/<date>-<role>/01-….png
//   await ux(page)                                                  // the UX agent's measuring helper as window.__ux
//   console.log(await page.evaluate(() => __ux.snap('.topic-tiles', '.topic-panel .u-over')))
//   await page.mouse.click(x, y); await settled(page)               // real clicks: page.mouse or locator.click()
//   await done()
//
// Never wait a fixed time (`waitForTimeout`) for a page, a tab or a map: `settled` goes on as soon as it is ready.
// The standard pictures and measurements of every page are made by .claude/review-walk.mjs before the roles start.
//
// Environment: REVIEW_DIR = the screenshot folder (review-screenshots/<date>-<role>), REVIEW_URL (default :3500),
// REVIEW_USER / REVIEW_PASSWORD (default the review server's reviewer).
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
export const BASE = process.env.REVIEW_URL ?? 'http://127.0.0.1:3500'
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(BASE)) throw new Error('review-browser: the review server only (127.0.0.1)')

let browser // a promise: several pages may be opened at once
let session // the login, kept: one login per script, not one per page

/** Runs in every page before its own code: remembers when the page last changed and when a map last drew. */
function watch() {
  const w = (window.__settle = { changed: performance.now(), drawn: 0 })
  // not the numbers of a live page, nor the markers of a map that follows the boat: both never rest
  const inMap = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest('.maplibregl-map')
  new MutationObserver((all) => {
    if (all.some((m) => !inMap(m.target))) w.changed = performance.now()
  }).observe(document, { subtree: true, childList: true, attributes: true })
  // MapLibre draws only while something is still loading, fading in or moving
  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    for (const name of ['drawArrays', 'drawElements']) {
      const draw = C?.prototype[name]
      if (draw) C.prototype[name] = function (...args) { w.drawn = performance.now(); return draw.apply(this, args) }
    }
  }
}

const loading = new WeakMap() // page → its requests still under way

/**
 * A fresh browser context (own cookies), logged in unless `login: false`; `phone` = an iPhone 13 (touch, 390×844);
 * `touch` = a touch screen of the given size (the app's rules for fingers apply, styles/touch.css).
 */
export async function open({ width = 1440, height = 900, phone = false, touch = false, theme = 'light', login = true } = {}) {
  await (browser ??= launch())
  if (login) await (session ??= signIn())
  const ctx = await (await browser).newContext({
    ...(phone ? devices['iPhone 13'] : { viewport: { width, height }, ...(touch ? { hasTouch: true, isMobile: true } : {}) }),
    colorScheme: theme,
    baseURL: BASE,
    ...(login ? { storageState: await session } : {}),
  })
  await ctx.addInitScript(watch)
  const page = await ctx.newPage()
  const open = new Set()
  loading.set(page, open)
  page.on('request', (r) => r.resourceType() !== 'eventsource' && open.add(r))
  page.on('requestfinished', (r) => open.delete(r))
  page.on('requestfailed', (r) => open.delete(r))
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) for (const r of open) if (r.isNavigationRequest()) open.delete(r)
  })
  return page
}

/** One empty tab stays open: Chrome may refuse a new one in the moment its last one closes. */
async function launch() {
  const b = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome' })
  await b.newPage()
  return b
}

async function signIn() {
  const ctx = await (await browser).newContext({ baseURL: BASE })
  const page = await ctx.newPage()
  await page.goto('/login')
  await page.getByLabel('Username').fill(process.env.REVIEW_USER ?? 'reviewer')
  await page.getByLabel('Password').fill(process.env.REVIEW_PASSWORD ?? 'review-only-123')
  await page.getByRole('button', { name: /sign in|log in/i }).click()
  await page.waitForURL(/boats/)
  const state = await ctx.storageState()
  await ctx.close()
  return state
}

/**
 * Waits until the page is ready: nothing loading, no placeholder on it, its animations over, and neither the page nor
 * a map has changed for `quiet` ms (`map: false`: whatever the maps do, for measuring the layout). Returns what it still waited for after `timeout` ms, or '' when the page is ready.
 */
export async function settled(page, { quiet = 350, timeout = 12_000, map = true } = {}) {
  const start = Date.now()
  const open = loading.get(page) ?? new Set()
  let why = ''
  while (Date.now() - start < timeout) {
    await new Promise((r) => setTimeout(r, 60))
    const state = await page
      .evaluate(() => {
        const now = performance.now()
        const w = window.__settle
        const moving = document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity)
        const busy = document.querySelector('[aria-busy="true"], [class*="skeleton-"]')
        return {
          busy: busy ? `placeholder .${busy.className || busy.tagName}` : moving ? 'animation' : document.fonts.status === 'loading' ? 'fonts' : '',
          page: now - w.changed,
          map: now - w.drawn,
        }
      })
      .catch(() => null) // between two pages
    if (!state) why = 'navigation'
    else if (open.size) why = `loading ${[...open][0].url().replace(BASE, '').slice(0, 90)}`
    else if (state.busy) why = state.busy
    else if (map && state.map < quiet) why = 'map still drawing'
    else if (state.page < quiet) why = 'page still changing'
    else if (Date.now() - start < quiet) why = 'just started'
    else return ''
  }
  return why
}

/** A screenshot into REVIEW_DIR, named like the rules ask (`NN-page-what`); full page with `{ fullPage: true }`. */
export async function shot(page, name, options = {}) {
  const dir = process.env.REVIEW_DIR
  if (!dir) throw new Error('review-browser: set REVIEW_DIR to review-screenshots/<date>-<role>')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${name}.png`)
  await (options.fullPage ? whole(page, path) : page.screenshot({ path, ...options }))
  return path
}

/**
 * The whole page on one picture: in a window as tall as the page, so that bars stay at its end. Playwright's own way leaves maps
 * empty on a touch screen. The maps keep the height they have in the real window, though theirs follows the window's.
 */
async function whole(page, path) {
  const size = page.viewportSize()
  const height = await page.evaluate(() => {
    for (const map of document.querySelectorAll('.maplibregl-map')) {
      for (let e = map, h = map.offsetHeight; e && e !== document.body && Math.abs(e.offsetHeight - h) < 3; e = e.parentElement) {
        e.dataset.held = e.getAttribute('style') ?? ''
        for (const p of ['height', 'min-height', 'max-height']) e.style.setProperty(p, `${e.offsetHeight}px`, 'important')
      }
    }
    return document.scrollingElement.scrollHeight
  })
  if (height > size.height) {
    await page.setViewportSize({ width: size.width, height })
    await settled(page)
  }
  await page.screenshot({ path })
  await page.evaluate(() => {
    for (const e of document.querySelectorAll('[data-held]')) {
      e.style.cssText = e.dataset.held
      delete e.dataset.held
    }
  })
  if (height > size.height) {
    await page.setViewportSize(size)
    await settled(page, { map: false })
  }
}

/** Installs the UX agent's measuring helper (the ```js block in .claude/agents/ux-designer.md) as `window.__ux`. */
export async function ux(page) {
  const md = readFileSync(join(REPO, '.claude/agents/ux-designer.md'), 'utf8')
  const code = md.match(/```js\n([\s\S]*?)```/)?.[1]
  if (!code) throw new Error('review-browser: no ```js helper in ux-designer.md')
  await page.evaluate(code)
}

export async function done() {
  await (await browser)?.close()
  browser = undefined
  session = undefined
}
