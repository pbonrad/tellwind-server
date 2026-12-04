/**
 * Finds simulator routes that stay on the water: for each pair of guide points a shortest path
 * over OpenFreeMap's water areas (drawn black on white in Chrome via MapLibre, see route.html),
 * kept a few hundred metres off the shore, reduced to straight legs, then legs that touch land at
 * zoom 14 are routed again in higher resolution. Harbours are moved to the nearest water.
 *
 *   node scripts/sim-routes/build.mjs [plan.json] > out.json
 *
 * Prints {harbours, routes} as JSON; progress goes to stderr. Check the result with check.mjs
 * (`node scripts/sim-routes/check.mjs out.json`), then copy the points into scenarios.ts by hand:
 * each route there must start and end exactly at its harbour.
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
const here = path.dirname(new URL(import.meta.url).pathname)
const repo = path.resolve(here, '../..')
const plan = JSON.parse(fs.readFileSync(process.argv[2] ?? path.join(here, 'plan.json'), 'utf8'))
const pw = (await import(path.join(repo, 'node_modules/playwright/index.mjs'))).default
const ml = path.join(repo, 'node_modules/maplibre-gl/dist')
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0]
  const f = u.startsWith('/ml/') ? path.join(ml, path.basename(u)) : path.join(here, 'route.html')
  const type = f.endsWith('.mjs') ? 'text/javascript' : 'text/html'
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end() } else { res.writeHead(200, { 'content-type': type }); res.end(d) } })
}).listen(0, '127.0.0.1')
await new Promise((r) => server.once('listening', r))
const browser = await pw.chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome' })
const page = await browser.newPage({ viewport: { width: 2400, height: 2000 } })
page.on('pageerror', (e) => console.error('page error', e.message))
await page.goto(`http://127.0.0.1:${server.address().port}/`)
await page.waitForFunction(() => window.ready, null, { timeout: 60000 })
const harbours = {}
for (const [n, p] of Object.entries(plan.harbours)) harbours[n] = await page.evaluate(([p]) => window.harbour(p), [p])
const resolve = (g) => (typeof g === 'string' ? harbours[g] ?? plan.points[g] : g)
const routes = {}
for (const [n, r] of Object.entries(plan.routes)) {
  const res = await page.evaluate(([g, o]) => window.route(g, o), [r.guides.map(resolve), r.opts ?? {}])
  if (!res.error && r.refine !== false) {
    for (let pass = 0; pass < 3; pass++) {
      const before = res.points.length
      res.points = await page.evaluate(([p, o]) => window.refine(p, o), [res.points, r.opts ?? {}])
      if (res.points.length === before) break
    }
  }
  if (res.error) console.error(n, res.error)
  else console.error(n, res.points.length, 'points', res.meta)
  routes[n] = res.points
}
console.log(JSON.stringify({ harbours, routes }))
await browser.close()
server.close()
