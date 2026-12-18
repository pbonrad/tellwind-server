import type { Message } from './channels/index.ts'
import type { NotifyEvent } from './events.ts'

/** "12 minutes", "3 hours", "2 days" (English; translations later). */
export function duration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000))
  if (min < 90) return `${min} minute${min === 1 ? '' : 's'}`
  const h = Math.round(min / 60)
  if (h < 36) return `${h} hours`
  return `${Math.round(h / 24)} days`
}

/** "in about 5 hours", "within the hour". */
export function inAbout(ms: number): string {
  const h = Math.round(ms / 3600_000)
  return h < 1 ? 'within the hour' : `in about ${h} hour${h === 1 ? '' : 's'}`
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
/** "SW" for a direction the wind comes from (rad). */
export const compass = (rad: number) => COMPASS[Math.round((((rad * 180) / Math.PI) % 360 + 360) % 360 / 45) % 8]!

/** The battery's id as people say it: "house battery", "starter battery", "battery 1". */
const batteryName = (id: string) => (/^\d+$/.test(id) ? `battery ${id}` : `${id} battery`)

/**
 * The text of a notification, in English (one place, for translations later). Places by name only, like
 * routes in the web app (owner's decision: no country codes). `url`: the page it links to, if any.
 */
/** A country's English name ("Germany"); the code when unknown. */
function country(code: string): string {
  try {
    return new Intl.DisplayNames('en', { type: 'region' }).of(code) ?? code
  } catch {
    return code
  }
}

/** The flag emoji of a country code (regional indicator letters). */
const flag = (code: string) => (/^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '')

export function messageFor(boatName: string, event: NotifyEvent, url: string | undefined, now = new Date()): Message {
  const m = (title: string, body: string, priority: Message['priority'], tags: string[]): Message => ({
    title,
    body,
    priority,
    tags,
    ...(url ? { url } : {}),
  })
  switch (event.kind) {
    case 'offline':
      return m(
        `${boatName} is offline`,
        event.lastSeenAt ? `Nothing received for ${duration(now.getTime() - event.lastSeenAt.getTime())}.` : 'Nothing received yet.',
        'default',
        ['satellite'],
      )
    case 'online':
      return m(`${boatName} is online again`, 'Data is coming in again.', 'low', ['satellite'])
    case 'departed': {
      const to = event.destination ? ` to ${event.destination.name}` : ''
      return m(
        event.place ? `${boatName} left ${event.place.name}` : `${boatName} is under way`,
        event.place ? `Under way from ${event.place.name}${to}.` : to ? `Under way${to}.` : 'The boat started moving.',
        'default',
        ['sailboat'],
      )
    }
    case 'noDestination':
      return m(
        `${boatName}: no destination set`,
        'Under way while a share link is live: choose a destination from your routes, so visitors see where to and when.',
        'low',
        ['round_pushpin'],
      )
    case 'borderCrossed':
      return m(`${boatName} entered ${country(event.to)} ${flag(event.to)}`, `Under way from ${country(event.from)} into ${country(event.to)}.`, 'default', ['world_map'])
    case 'arrived':
      return m(
        event.place ? `${boatName} arrived in ${event.place.name}` : `${boatName} has stopped`,
        event.place ? `Moored in ${event.place.name}.` : 'The boat is no longer moving.',
        'default',
        ['anchor'],
      )
    case 'batteryLow':
      return m(
        `${boatName}: ${batteryName(event.battery)} low`,
        event.stateOfCharge !== null
          ? `State of charge ${Math.round(event.stateOfCharge * 100)} %.`
          : `Voltage ${(event.voltage ?? 0).toFixed(1)} V.`,
        'high',
        ['battery'],
      )
    case 'weather': {
      // short: a phone's or Mac's banner shows about 30 characters of the title and two lines of the body
      const w = event.warning
      const when = inAbout(Date.parse(w.peakAt) - now.getTime())
      const who = event.place ? `${boatName}, ${event.place.name}` : boatName
      const gust = w.gust === null ? null : `${Math.round(w.gust / (1852 / 3600))} kn${w.direction === null ? '' : ` ${compass(w.direction)}`}`
      return w.kind === 'gusts'
        ? m(`Gusts up to ${gust}`, `${who}: strongest ${when}.`, 'high', ['warning', 'dash'])
        : m(`Thunderstorms expected`, `${who}: first ${when}${gust ? `, gusts ${gust}` : ''}.`, 'high', ['warning', 'zap'])
    }
  }
}
