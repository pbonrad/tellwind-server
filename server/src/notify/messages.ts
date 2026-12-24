import type { Message } from './channels/index.ts'
import { KNOT } from '../tracks/params.ts'
import type { RatingWarningDto, RatingWarningKind } from '../weather/rating.ts'
import type { BatteryState, NotifyEvent } from './events.ts'

/** "12 minutes", "3 hours", "2 days" (English; translations later). */
export function duration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000))
  if (min < 90) return `${min} minute${min === 1 ? '' : 's'}`
  const h = Math.round(min / 60)
  if (h < 36) return `${h} hours`
  return `${Math.round(h / 24)} days`
}

/** "in about 5 hours", "within the hour"; from a day and a half in half days, "in about 2½ days". */
export function inAbout(ms: number): string {
  const h = Math.round(ms / 3600_000)
  if (h >= 36) {
    const halves = Math.round(h / 12)
    return `in about ${Math.floor(halves / 2)}${halves % 2 ? '½' : ''} days`
  }
  return h < 1 ? 'within the hour' : `in about ${h} hour${h === 1 ? '' : 's'}`
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
/** "SW" for a direction the wind comes from (rad). */
export const compass = (rad: number) => COMPASS[Math.round((((rad * 180) / Math.PI) % 360 + 360) % 360 / 45) % 8]!

/** The battery's id as people say it: "house battery", "starter battery", "battery 1". */
export const batteryName = (id: string) => (/^\d+$/.test(id) ? `battery ${id}` : `${id} battery`)

/** The levels' names, as the web app says them (`rating.label.*`). */
const LEVELS = ['Easy', 'Light', 'Sustained', 'Demanding', 'Dangerous']
const levelName = (level: number) => LEVELS[level - 1] ?? `Level ${level}`

export const kn = (v: number | null) => `${Math.round((v ?? 0) / KNOT)} kn`
export const nm = (v: number | null | undefined) => {
  const d = (v ?? 0) / 1852
  return `${d < 10 ? d.toFixed(1).replace(/\.0$/, '') : Math.round(d)} nm`
}

/** An alert on the way in a few words, in nautical units as the other messages; null: not in a message. */
function alertText(w: RatingWarningDto): string | null {
  switch (w.kind) {
    case 'wind':
      return `wind up to ${kn(w.peak)}`
    case 'gusts':
      return `gusts up to ${kn(w.peak)}`
    case 'sea':
      return `waves up to ${(w.peak ?? 0).toFixed(1)} m`
    case 'windAgainstTide':
      return 'wind against tide'
    case 'shortChop':
      return w.counts ? 'short chop' : 'short chop from astern'
    case 'thunder':
      return 'thunderstorms'
    case 'visibility':
      return `visibility down to ${nm(w.peak)}`
    case 'darkArrival':
      if (w.beforeSunrise) return 'arrival before sunrise'
      return w.afterDusk === false ? 'arrival after sunset' : 'arrival after dark'
    case 'upwind':
      return `upwind for ${nm(w.distance)}`
    case 'lightWind':
      return `little wind for ${nm(w.distance)}`
    case 'rain':
      return null
  }
}

/** At most this many alerts in a message: a banner shows about two lines. */
const MAX_ALERTS = 3
const LOWEST: ReadonlySet<RatingWarningKind> = new Set(['visibility', 'upwind', 'lightWind'])

/**
 * The passage's alerts in words, one per kind (its worst place; a beat's and a calm's distances added up), in the
 * order given (by importance), but gusts before short chop, and thunderstorms always among those that fit (sailor
 * review 2026-12-23). `when`: with the time to it.
 */
function alertsText(warnings: RatingWarningDto[], now: Date, when: boolean): string {
  const byKind = new Map<RatingWarningKind, RatingWarningDto>()
  for (const w of warnings) {
    const m = byKind.get(w.kind)
    const worse = !m || (w.peak !== null && (m.peak === null || (LOWEST.has(w.kind) ? w.peak < m.peak : w.peak > m.peak)))
    const distance = w.distance === undefined ? undefined : w.distance + (m?.distance ?? 0)
    byKind.set(w.kind, { ...(worse ? w : m), ...(distance === undefined ? {} : { distance }) })
  }
  const alerts = [...byKind.values()]
  const place = (kind: RatingWarningKind) => alerts.findIndex((w) => w.kind === kind)
  const move = (from: number, to: number) => alerts.splice(to, 0, ...alerts.splice(from, 1))
  if (place('shortChop') >= 0 && place('gusts') > place('shortChop')) move(place('gusts'), place('shortChop'))
  const rain = place('rain')
  if (rain >= 0) alerts.splice(rain, 1) // never in a message
  if (place('thunder') >= MAX_ALERTS) move(place('thunder'), MAX_ALERTS - 1)
  return alerts
    .flatMap((w) => {
      const text = alertText(w)
      const time = when && w.kind !== 'darkArrival' ? ` ${inAbout(Date.parse(w.peakAt ?? w.from) - now.getTime())}` : ''
      return text ? [text + time] : []
    })
    .slice(0, MAX_ALERTS)
    .join(', ')
}

/** "house battery 71 % (12.8 V)", "starter battery 12.8 V". */
function batteryText({ id, stateOfCharge, voltage }: BatteryState): string {
  const volts = voltage === null ? null : `${voltage.toFixed(1)} V`
  if (stateOfCharge === null) return `${batteryName(id)} ${volts}`
  return `${batteryName(id)} ${Math.round(stateOfCharge * 100)} %${volts ? ` (${volts})` : ''}`
}
/** At most this many batteries in "offline": it must stay short. */
const MAX_BATTERIES = 2

/** The title names the destination and the text the boat; without a name for it the title names the boat. */
const passageBody = (boatName: string, place: { name: string } | null, text: string) =>
  place ? `${boatName}: ${text.charAt(0).toLowerCase()}${text.slice(1)}` : text.charAt(0).toUpperCase() + text.slice(1)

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
    case 'offline': {
      // where it lies and how the batteries were: whether someone has to go and look (sailor review)
      const since = event.lastSeenAt ? `othing received for ${duration(now.getTime() - event.lastSeenAt.getTime())}.` : 'othing received yet.'
      const batteries = (event.batteries ?? []).slice(0, MAX_BATTERIES).map(batteryText).join(', ')
      return m(
        `${boatName} is offline`,
        `${event.moored && event.place ? `Moored in ${event.place.name}, n` : 'N'}${since}${batteries ? ` Last: ${batteries}.` : ''}`,
        'default',
        ['satellite'],
      )
    }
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
    // the passage: how long from now, as the other messages (the server knows no time zone)
    case 'passageOutlook': {
      const alerts = alertsText(event.warnings, now, false)
      const there = `There ${inAbout(event.arrive.getTime() - now.getTime())}.`
      return m(
        event.place ? `To ${event.place.name}: ${levelName(event.level)}` : `${boatName}: ${levelName(event.level)} passage`,
        passageBody(boatName, event.place, alerts ? `${alerts}. ${there}` : there),
        'default',
        ['compass'],
      )
    }
    case 'passageWorse': {
      const alerts = alertsText(event.warnings, now, true)
      return m(
        `${event.place ? `To ${event.place.name}` : boatName}: ${event.raised ? `now ${levelName(event.level)}` : 'forecast worse'}`,
        passageBody(boatName, event.place, `${alerts || 'the forecast for the rest of the way got worse'}.`),
        'high',
        ['warning', 'compass'],
      )
    }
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
