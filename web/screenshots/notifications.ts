/**
 * The pictures of docs/notifications.md (docs/screenshots/notification-*.png): each notification drawn as a banner,
 * with the title and text the server's own `messageFor` makes of a sample event. Made-up boat and passage; needs no
 * server and no database. Run it again when a text in server/src/notify/messages.ts changes, and check the page.
 *
 *   npm run screenshots:notifications      (a browser as for `npm run screenshots`)
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { zoneClock } from '../../server/src/notify/clock.ts'
import type { NotifyEvent } from '../../server/src/notify/events.ts'
import { messageFor } from '../../server/src/notify/messages.ts'
import type { RatingWarningDto } from '../../server/src/weather/rating.ts'
import type { WeatherWarningDto } from '../../server/src/weather/warnings.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const OUT = join(ROOT, 'docs/screenshots')
const BOAT = 'Blue Haven'
/** 09:00 on board. */
const NOW = new Date('2026-06-13T07:00:00Z')
const KNOT = 1852 / 3600
const NM = 1852
const inHours = (h: number) => new Date(NOW.getTime() + h * 3600_000)
const laboe = { name: 'Laboe', country: 'DE' }
const place = { name: 'Sønderborg', country: 'DK' }

/** An alert on the way, `hours` from now. */
const alert = (kind: RatingWarningDto['kind'], hours: number, over: Partial<RatingWarningDto> = {}): RatingWarningDto => ({
  kind, from: inHours(hours).toISOString(), to: inHours(hours + 1).toISOString(), fromAlong: 0, toAlong: 1, peak: null, peakAt: inHours(hours).toISOString(), counts: false, ...over,
})
const weather = (kind: WeatherWarningDto['kind'], hours: number, gust: number): NotifyEvent => {
  const at = inHours(hours).toISOString()
  return { kind: 'weather', place, warning: { kind, from: at, to: inHours(hours + 1).toISOString(), peakAt: at, gust: gust * KNOT, direction: (225 * Math.PI) / 180 } }
}

const outlook: NotifyEvent = { kind: 'passageOutlook', place, level: 3, warnings: [alert('gusts', 5, { peak: 27 * KNOT }), alert('upwind', 2, { distance: 6.5 * NM })], arrive: inHours(9) }
const thunder: NotifyEvent = { kind: 'passageWorse', place, level: 3, raised: false, warnings: [alert('thunder', 7)] }
const border: NotifyEvent = { kind: 'borderCrossed', from: 'DE', to: 'DK', at: inHours(7.1), destination: place, ahead: { distance: 12 * NM, arrive: null } }
const arrived: NotifyEvent = { kind: 'arrived', place, at: inHours(9.1), sailed: { distance: 46 * NM, ms: 9 * 3600_000 } }
const since = inHours(-0.25)
const left: NotifyEvent = { kind: 'departed', place: laboe, destination: place, since, ahead: { distance: 45 * NM, arrive: inHours(9) } }
const marstal = { name: 'Marstal', country: 'DK' }
const bound: NotifyEvent = { kind: 'boundFor', place: marstal, ahead: { distance: 21 * NM, arrive: inHours(5) } }
const moored = { moored: true, place: laboe }

/** One picture per kind: its cases, each with a caption ('' for a single one). */
const PICTURES: Record<string, Array<[caption: string, event: NotifyEvent, visitor?: boolean]>> = {
  departed: [
    ['Owner and crew, with a destination set', left],
    ['Visitors of a share link', left, true],
    ['Without a destination', { kind: 'departed', place: laboe, since }],
    ['Start not known by name', { kind: 'departed', place: null, since }],
  ],
  outlook: [
    ['Gusts and a stretch upwind', outlook],
    ['Nothing to warn about', { kind: 'passageOutlook', place, level: 1, warnings: [], arrive: inHours(9) }],
  ],
  worse: [
    ['A higher level', { kind: 'passageWorse', place, level: 4, raised: true, warnings: [alert('wind', 5, { peak: 26 * KNOT, counts: true }), alert('gusts', 5, { peak: 33 * KNOT })] }],
    ['The same level, a new alert', thunder],
  ],
  bound: [
    ['Owner, crew and visitors', bound],
    ['Together with the outlook', { ...bound, outlook: { level: 2, warnings: [alert('upwind', 2, { distance: 4 * NM })], arrive: inHours(5) } }],
  ],
  'no-destination': [['', { kind: 'noDestination' }]],
  border: [
    ['With a destination set', border],
    ['Without a destination', { kind: 'borderCrossed', from: 'DE', to: 'DK', at: inHours(7.1) }],
  ],
  arrived: [
    ['Place known by name', arrived],
    ['Place not known', { ...arrived, place: null }],
  ],
  offline: [
    ['Moored, with battery values', { kind: 'offline', lastSeenAt: inHours(-1 / 6), ...moored, batteries: [{ id: 'house', stateOfCharge: 0.71, voltage: 12.8 }, { id: 'starter', stateOfCharge: null, voltage: 12.7 }] }],
    ['Under way', { kind: 'offline', lastSeenAt: inHours(-1 / 6), moored: false }],
  ],
  online: [['', { kind: 'online', offlineSince: inHours(-3), ...moored }]],
  battery: [
    ['A battery that reports its charge', { kind: 'batteryLow', battery: 'house', stateOfCharge: 0.28, voltage: 12.1, at: NOW, ...moored }],
    ['A battery that reports only its voltage', { kind: 'batteryLow', battery: 'starter', stateOfCharge: null, voltage: 11.8, at: NOW, ...moored }],
  ],
  weather: [
    ['Gusts', weather('gusts', 6, 31)],
    ['Thunderstorms', weather('thunder', 3, 28)],
  ],
}
/** After the passage, newest first; "left" is gone: "arrived" replaces it (`tagFor`). */
const DAY: Array<[time: string, event: NotifyEvent]> = [['now', arrived], ['2 h ago', border], ['6 h ago', thunder], ['9 h ago', outlook]]

const icon = readFileSync(join(ROOT, 'web/public/favicon.svg'), 'utf8')
const esc = (s: string) => s.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)
const banner = (event: NotifyEvent, time = 'now', visitor = false) => {
  const m = messageFor(BOAT, event, undefined, NOW, visitor, zoneClock('Europe/Berlin', NOW))
  return `<div class="n">${icon}<div><time>${time}</time><b>${esc(m.title)}</b><span>${esc(m.body)}</span></div></div>`
}
const page = (body: string) => `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.35 system-ui,sans-serif;color:#13202c}
#pic{width:440px;padding:16px;border-radius:20px;background:#e3eefa}
p{margin:14px 4px 6px;font-size:14px;color:#4c5b6a}p:first-child{margin-top:0}
.n{display:grid;grid-template-columns:38px 1fr;gap:11px;padding:12px 14px;border-radius:18px;background:#fff;box-shadow:0 1px 5px #0a28462e}
.n+.n{margin-top:8px}.n svg{width:38px;height:38px}b,span{display:block}time{float:right;margin-left:8px;font-size:13px;color:#4c5b6a}
#pic.phone{width:400px;padding:26px 22px 24px;border:11px solid #0a1420;border-radius:46px;background:linear-gradient(#17406b,#2f7fb8 62%,#0d4a7c 62.3%,#0a3355)}
.clock{margin:0 0 22px;text-align:center;font-size:64px;font-weight:600;line-height:1.1;color:#fff}
</style>${body}`

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {})
const tab = await browser.newPage({ viewport: { width: 500, height: 800 }, deviceScaleFactor: 2 })
const draw = async (name: string, body: string) => {
  await tab.setContent(page(body))
  await tab.locator('#pic').screenshot({ path: join(OUT, `notification-${name}.png`), omitBackground: true })
  console.log(`  docs/screenshots/notification-${name}.png`)
}
await draw('day', `<div id="pic" class="phone"><div class="clock">18:12</div>${DAY.map(([time, event]) => banner(event, time)).join('')}</div>`)
for (const [name, cases] of Object.entries(PICTURES)) {
  await draw(name, `<div id="pic">${cases.map(([caption, event, visitor]) => (caption ? `<p>${caption}</p>` : '') + banner(event, 'now', visitor)).join('')}</div>`)
}
await browser.close()
