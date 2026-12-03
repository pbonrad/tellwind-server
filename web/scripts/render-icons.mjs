// Renders the app icons (PNG) from SVG with Playwright's Chromium: `node web/scripts/render-icons.mjs`
// (PLAYWRIGHT_CHANNEL=chrome to use the installed Chrome). The PNGs are committed; run again only
// when web/public/favicon.svg or web/icons/maskable.svg change.
import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

const dir = new URL('../', import.meta.url)
const svg = (path) => readFileSync(new URL(path, dir), 'utf8')
const ICONS = [
  // [file, source, size]: "any" icons keep the rounded square; maskable and Apple ones fill the square
  ['public/icon-192.png', 'public/favicon.svg', 192],
  ['public/icon-512.png', 'public/favicon.svg', 512],
  ['public/icon-maskable-512.png', 'icons/maskable.svg', 512],
  ['public/apple-touch-icon.png', 'icons/maskable.svg', 180],
]

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {})
const page = await browser.newPage()
for (const [file, source, size] of ICONS) {
  await page.setViewportSize({ width: size, height: size })
  const markup = svg(source).replace('<svg ', `<svg width="${size}" height="${size}" `)
  await page.setContent(`<html><body style="margin:0;background:transparent">${markup}</body></html>`)
  await page.locator('svg').screenshot({ path: new URL(file, dir).pathname, omitBackground: true })
  console.log(file)
}
await browser.close()
