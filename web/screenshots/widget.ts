/**
 * The pictures of docs/widget.md (docs/screenshots/widget-*.png): the widget drawn by the script people paste into
 * Scriptable (src/settings/widget-script.js), run with a stand-in for that app (scriptable.js), and the Shortcut's
 * answers by the server's own `statusText`. Made-up boat and statuses; needs no server and no database. Run it again
 * when the script or server/src/widget/status.ts changes, and check the page.
 *
 *   npm run screenshots:widget      (a browser as for `npm run screenshots`)
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { statusText, type WidgetStatusDto } from '../../server/src/widget/status.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const OUT = join(ROOT, 'docs/screenshots')
/** 11:00 in Kiel. */
const NOW = new Date('2026-06-13T09:00:00Z')
const inHours = (h: number) => new Date(NOW.getTime() + h * 3600_000).toISOString()

// ---- Statuses, as GET /api/v1/boat-status answers them ----
const steps = (wind: number[], gust: number[]) => wind.map((w, i) => ({ ts: inHours(3 * (i + 1)), wind: w, gust: gust[i]! }))
const moored: WidgetStatusDto = {
  boat: 'Blue Haven', state: 'moored', home: false, title: 'Moored in Kiel', last: null, asOf: inHours(-4 / 60), warnings: [],
  wind: { speed: 9, from: 225, direction: 'SW' }, temperature: '17°', sky: { icon: '02d', text: 'mainly clear' },
  forecast: steps([10, 12, 13, 11, 9, 8, 7, 9], [15, 19, 21, 18, 14, 12, 11, 14]), peak: { ts: inHours(9), gust: '21 kn' },
  passage: null, battery: { name: 'House battery', text: '82 % · 12.7 V', low: false },
}
const gusts: WidgetStatusDto = {
  ...moored,
  wind: { speed: 12, from: 225, direction: 'SW' }, sky: { icon: '10d', text: 'light rain' },
  forecast: steps([14, 17, 20, 18, 14, 11, 9, 8], [21, 26, 31, 28, 21, 17, 14, 12]), peak: { ts: inHours(9), gust: '31 kn' },
  warnings: [{ kind: 'gusts', text: 'Strong gusts: 31 kn', short: 'Strong gusts', at: inHours(9) }],
}
const lowBattery: WidgetStatusDto = {
  ...moored,
  battery: { name: 'House battery', text: '28 % · 12.1 V', low: true },
  warnings: [{ kind: 'battery', text: 'House battery low: 28 % · 12.1 V', short: 'House battery low', at: null }],
}
const sailing: WidgetStatusDto = {
  ...moored, state: 'sailing', title: 'Sailing to Marstal', asOf: inHours(-2 / 60), wind: { speed: 14, from: 270, direction: 'W' },
  passage: { speed: '6.2 kn', sailed: '23 nm', destination: 'Marstal', toGo: '14 nm', eta: inHours(2.5), progress: 0.62 },
}
const noDestination: WidgetStatusDto = {
  ...sailing, title: 'Sailing from Kiel', passage: { speed: '6.2 kn', sailed: '23 nm', destination: null, toGo: null, eta: null, progress: null },
}
const offline: WidgetStatusDto = { ...moored, state: 'offline', title: 'Offline', last: 'Moored in Kiel', asOf: inHours(-3) }
const offlineUnderWay: WidgetStatusDto = { ...offline, last: 'Under way to Marstal' }
const offlineGusts: WidgetStatusDto = { ...gusts, state: 'offline', title: 'Offline', last: 'Moored in Kiel', asOf: inHours(-3) }

// ---- Drawing ----
/** The SF Symbols the script uses, drawn here: Apple's own may not be used in pictures like these. */
const svg = (body: string) => `<svg viewBox="0 0 24 24" fill="currentColor">${body}</svg>`
const cloud = '<path d="M6.5 17h11a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.6 10.1 3.5 3.5 0 0 0 6.5 17z"/>'
const icons = {
  'cloud.sun.fill': svg(`<circle cx="8" cy="7.5" r="3"/><path stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M8 1.5v1M2 7.5h1M3.8 3.3l.7.7M12.2 3.3l-.7.7"/><g transform="translate(3.5 5.5) scale(.85)">${cloud}</g>`),
  'cloud.rain.fill': svg(`<g transform="translate(0 -2)">${cloud}</g><path stroke="currentColor" stroke-width="1.6" stroke-linecap="round" d="M8.5 17.5 7 21M12.5 17.5 11 21M16.5 17.5 15 21"/>`),
  'sailboat.fill': svg('<path d="M11 2v14H3zM13 6l7 10h-7zM2 18h20l-3 4H5z"/>'),
  'house.fill': svg('<path d="M12 2 1 12h3v10h6v-7h4v7h6V12h3z"/>'),
  'wifi.slash': svg('<g fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M2 9a15 15 0 0 1 20 0M6 13.5a9 9 0 0 1 12 0M4 3l16 18"/></g><circle cx="12" cy="18.5" r="2"/>'),
}
const SIZES = { medium: [338, 158], small: [158, 158], accessoryRectangular: [160, 72], accessoryCircular: [72, 72], accessoryInline: [240, 24] } as const
type Family = keyof typeof SIZES

const script = readFileSync(join(ROOT, 'web/src/settings/widget-script.js'), 'utf8')
const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {})
const tab = await browser.newPage({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'Europe/Berlin' })
await tab.clock.setFixedTime(NOW)

const style = `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.35 system-ui,sans-serif;color:#13202c}
#pic{width:max-content;padding:18px;border-radius:20px;background:#e3eefa}
p{margin:16px 4px 7px;font-size:14px;color:#4c5b6a}p:first-child{margin-top:0}
.row{display:flex;gap:16px;align-items:center}
.widget{display:flex;flex-direction:column;align-items:flex-start;justify-content:center;overflow:hidden;flex:none;color:#fff;text-align:left}
.medium,.small{border-radius:24px;box-shadow:0 2px 8px #0a284640}
.stack{display:flex;align-items:flex-start;flex:none;max-width:100%}.stack.fill{width:100%}
.text{flex:none;max-width:100%}.stack .text{max-width:none}.image{flex:none;display:block}
.accessoryCircular{align-items:center;border-radius:50%;background:#ffffff2e}
.accessoryInline{align-items:center}
/* iOS shows Lock Screen widgets in one colour */
.accessoryCircular .image{filter:grayscale(1) brightness(1.3)}
.lock{padding:16px 22px;border-radius:26px;background:linear-gradient(#17406b,#2f7fb8)}
.phone{width:386px;height:430px;padding:22px 13px;border:11px solid #0a1420;border-radius:52px;background:linear-gradient(#17406b,#2f7fb8 62%,#0d4a7c 62.3%,#0a3355);color:#fff}
.phone .medium{width:338px}.clock{text-align:center;font-size:76px;font-weight:600;line-height:1.1;margin-bottom:14px}
.phone .accessoryInline{margin:14px auto 0}.phone .row{justify-content:center}
.apps{display:grid;grid-template-columns:repeat(4,58px);justify-content:space-between;gap:22px 0;margin:26px 8px}.apps i{height:58px;border-radius:14px;background:#ffffff38}
.watch{width:230px;min-height:250px;padding:26px 16px;border:9px solid #39424c;border-radius:52px;background:#000;color:#fff;font-size:16px}
</style>`

await tab.setContent(style)
await tab.addScriptTag({ content: readFileSync(join(import.meta.dirname, 'scriptable.js'), 'utf8') })
/** The widget as HTML, by the script itself. */
const widget = async (family: Family, answer: WidgetStatusDto | number | null) => {
  const [width, height] = SIZES[family]
  const drawn = await tab.evaluate(
    ([source, options]) => (globalThis as unknown as { drawWidget: DrawWidget }).drawWidget(source, options),
    [script, { family, width, height, answer, icons }] as const,
  )
  for (const problem of drawn.problems) console.warn(`  ! ${problem}`)
  // what is on a canvas is not in the HTML: put it in as an image
  let i = 0
  return drawn.html.replace(/<canvas[^>]*?(style="[^"]*")[^>]*><\/canvas>/g, (_all, css: string) => `<img class="image" ${css} src="${drawn.canvases[i++]}">`)
}
type DrawWidget = (source: string, options: object) => Promise<{ html: string; canvases: string[]; problems: string[] }>

const pictures: Record<string, string> = {}
const row = (...parts: string[]) => `<div class="row">${parts.join('')}</div>`
const both = async (answer: WidgetStatusDto | number | null) => row(await widget('medium', answer), await widget('small', answer))
const lock = async (answer: WidgetStatusDto) =>
  `<div class="lock">${row(await widget('accessoryCircular', answer), await widget('accessoryRectangular', answer), await widget('accessoryInline', answer))}</div>`
const watch = (answer: WidgetStatusDto) => `<div class="watch">${statusText(answer, NOW)}</div>`

pictures.phone = `<div id="pic" class="row" style="background:none;padding:0;gap:26px">
<div class="phone">${await widget('accessoryInline', gusts)}<div class="clock">11:00</div>${row(await widget('accessoryCircular', gusts), await widget('accessoryRectangular', gusts))}</div>
<div class="phone">${await widget('medium', gusts)}<div class="apps">${'<i></i>'.repeat(8)}</div></div></div>`
pictures.moored = await both(moored)
pictures.warning = `<p>Strong gusts in the forecast</p>${await both(gusts)}<p>A low battery</p>${await both(lowBattery)}`
pictures['under-way'] = `<p>With a destination set</p>${await both(sailing)}<p>Without a destination</p>${await both(noDestination)}`
pictures.offline = `<p>Last seen moored</p>${await both(offline)}<p>The same with strong gusts coming</p>${await both(offlineGusts)}<p>Last seen under way</p>${await both(offlineUnderWay)}`
pictures['lock-screen'] = `<p>Moored</p>${await lock(moored)}<p>Under way</p>${await lock(sailing)}<p>Offline, last seen moored</p>${await lock(offline)}<p>Offline, last seen under way</p>${await lock(offlineUnderWay)}`
pictures.watch = row(watch(gusts), watch(sailing), watch(offline))
pictures.problem = `<p>The key was replaced or removed</p>${await both(401)}<p>No connection, and no status kept yet</p>${await both(null)}`

for (const [name, body] of Object.entries(pictures)) {
  await tab.setContent(style + (body.startsWith('<div id="pic"') ? body : `<div id="pic">${body}</div>`))
  await tab.locator('#pic').screenshot({ path: join(OUT, `widget-${name}.png`), omitBackground: true })
  console.log(`  docs/screenshots/widget-${name}.png`)
}
for (const s of [gusts, sailing, offline]) console.log(`  Shortcut: ${statusText(s, NOW)}`)
await browser.close()
