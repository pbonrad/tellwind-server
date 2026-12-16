// Playwright fallback for the browser roles of /role-review when the built-in browser tools are missing (e.g. in an
// editor session): see "Browser" in .claude/review-rules.md. Only for the review server (`npm run review:env`),
// simulator data only. A role writes a short script that imports this file by its absolute path and runs it with node:
//
//   import { open, shot, ux, done } from '<repo>/.claude/review-browser.mjs'
//   const page = await open({ width: 375, height: 812 })           // logged in as the reviewer; { login: false } for share links
//   await page.goto('/boats/1/routes')                              // paths go to the review server
//   await shot(page, '01-routes-phone-light')                       // → review-screenshots/<date>-<role>/01-….png
//   await ux(page)                                                  // the UX agent's measuring helper as window.__ux
//   console.log(await page.evaluate(() => __ux.snap('.topic-tiles', '.topic-panel .u-over')))
//   await page.mouse.click(x, y)                                    // real clicks: page.mouse or locator.click()
//   await done()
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

let browser

/** A fresh browser context (own cookies), logged in unless `login: false`; `phone` = an iPhone 13 (touch, 390×844). */
export async function open({ width = 1440, height = 900, phone = false, theme = 'light', login = true } = {}) {
  browser ??= await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome' })
  const ctx = await browser.newContext({
    ...(phone ? devices['iPhone 13'] : { viewport: { width, height } }),
    colorScheme: theme,
    baseURL: BASE,
  })
  const page = await ctx.newPage()
  if (login) {
    await page.goto('/login')
    await page.getByLabel('Username').fill(process.env.REVIEW_USER ?? 'reviewer')
    await page.getByLabel('Password').fill(process.env.REVIEW_PASSWORD ?? 'review-only-123')
    await page.getByRole('button', { name: /sign in|log in/i }).click()
    await page.waitForURL(/boats/)
  }
  return page
}

/** A screenshot into REVIEW_DIR, named like the rules ask (`NN-page-what`); full page with `{ fullPage: true }`. */
export async function shot(page, name, options = {}) {
  const dir = process.env.REVIEW_DIR
  if (!dir) throw new Error('review-browser: set REVIEW_DIR to review-screenshots/<date>-<role>')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${name}.png`)
  await page.screenshot({ path, ...options })
  return path
}

/** Installs the UX agent's measuring helper (the ```js block in .claude/agents/ux-designer.md) as `window.__ux`. */
export async function ux(page) {
  const md = readFileSync(join(REPO, '.claude/agents/ux-designer.md'), 'utf8')
  const code = md.match(/```js\n([\s\S]*?)```/)?.[1]
  if (!code) throw new Error('review-browser: no ```js helper in ux-designer.md')
  await page.evaluate(code)
}

export async function done() {
  await browser?.close()
  browser = undefined
}
