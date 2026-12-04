/**
 * Checks that the simulator's harbours and routes (server/src/sim/scenarios.ts) lie on the water:
 * every route is sampled every 50 m and each sample looked up in OpenFreeMap's water areas at
 * zoom 14, in Chrome via MapLibre. Prints the stretches on land; exit code 1 if there are any.
 *
 *   npm run check:sim-routes                 all routes and harbours
 *   node scripts/sim-routes/check.mjs kiel-laboe harbours
 *   node scripts/sim-routes/check.mjs out.json   routes from build.mjs instead
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
const here = path.dirname(new URL(import.meta.url).pathname)
const repo = path.resolve(here, '../..')
const only = process.argv.slice(2)
const { ROUTES, HARBOURS } = await import(path.join(repo, 'server/src/sim/scenarios.ts'))
const pw = (await import(path.join(repo, 'node_modules/playwright/index.mjs'))).default
const ml = path.join(repo, 'node_modules/maplibre-gl/dist')
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0]
  const f = u.startsWith('/ml/') ? path.join(ml, path.basename(u)) : path.join(here, 'check.html')
  const type = f.endsWith('.mjs') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html'
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end() } else { res.writeHead(200, { 'content-type': type }); res.end(d) } })
}).listen(0, '127.0.0.1')
await new Promise((r) => server.once('listening', r))
const routes = {}
if (only[0]?.endsWith('.json')) {
  const d = JSON.parse(fs.readFileSync(only[0], 'utf8'))
  for (const [n, pts] of Object.entries(d.routes)) if (pts) routes[n] = pts
  for (const [n, h] of Object.entries(d.harbours)) if (h) routes['harbour ' + n] = [h, h]
} else {
for (const [n, r] of Object.entries(ROUTES)) if (!only.length || only.includes(n)) routes[n] = [r.from, ...r.via]
for (const [n, h] of Object.entries(HARBOURS)) if (!only.length || only.includes('harbours')) routes['harbour ' + n] = [h, h]
}
const browser = await pw.chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome' })
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } })
page.on('pageerror', (e) => console.error('page error', e.message))
await page.goto(`http://127.0.0.1:${server.address().port}/`)
await page.waitForFunction(() => window.ready, null, { timeout: 60000 })
const res = await page.evaluate((r) => window.check(r), routes)
let failed = 0
for (const [n, bad] of Object.entries(res)) {
  // the canal route passes the Holtenau lock gates (drawn as land): that one stretch is expected
  const real = bad.filter((b) => !(n === 'holtenau-rendsburg' && b.startsWith('seg 2 ')))
  if (real.length) failed++
  console.log(real.length ? `✗ ${n}\n  ${real.join('\n  ')}` : `✓ ${n}`)
}
process.exitCode = failed ? 1 : 0
await browser.close()
server.close()
