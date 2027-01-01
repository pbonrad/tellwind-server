import type { Message } from './channels/index.ts'
import { type Clock, roughly } from './clock.ts'
import { KNOT } from '../tracks/params.ts'
import type { RatingWarningDto, RatingWarningKind } from '../weather/rating.ts'
import type { BatteryState, NotifyEvent, Outlook, Whereabouts } from './events.ts'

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
export const levelName = (level: number) => LEVELS[level - 1] ?? `Level ${level}`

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
    case 'strongCurrent':
      return 'current stronger than the boat'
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
 * review 2026-12-23). `when`: writes the time of each, said once where it is the same for all; null: no times.
 */
function alertsText(warnings: RatingWarningDto[], when: ((at: Date) => string) | null): string {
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
  const said = alerts
    .flatMap((w) => {
      const text = alertText(w)
      const time = when && w.kind !== 'darkArrival' ? when(new Date(w.peakAt ?? w.from)) : null
      return text ? [{ text, time }] : []
    })
    .slice(0, MAX_ALERTS)
  const timed = said.filter((a) => a.time !== null)
  if (timed.length > 1 && timed.every((a) => a.time === timed[0]!.time)) {
    return [...timed.map((a) => a.text), timed[0]!.time, ...said.filter((a) => a.time === null).map((a) => a.text)].join(', ')
  }
  return said.map((a) => (a.time ? `${a.text} ${a.time}` : a.text)).join(', ')
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** "moored in Kiel", "moored", "under way"; null when not known. */
const whereText = ({ moored, place }: Whereabouts) => (moored === undefined ? null : !moored ? 'under way' : place ? `moored in ${place.name}` : 'moored')
/** The same as a sentence to add, with the space before it. */
const whereSentence = (at: Whereabouts) => {
  const where = whereText(at)
  return where ? ` ${capital(where)}.` : ''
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
  place ? `${boatName}: ${text.charAt(0).toLowerCase()}${text.slice(1)}` : capital(text)

/** Countries said with "the" in a sentence. */
const WITH_THE: ReadonlySet<string> = new Set(['NL', 'GB', 'US', 'FO', 'IM', 'BS'])
/** A country's English name as said in a sentence ("Germany", "the Netherlands"); the code when unknown. */
function country(code: string): string {
  try {
    const name = new Intl.DisplayNames('en', { type: 'region' }).of(code) ?? code
    return WITH_THE.has(code) ? `the ${name}` : name
  } catch {
    return code
  }
}

/** The flag emoji of a country code (regional indicator letters). */
const flag = (code: string) => (/^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '')

/**
 * The text of a notification, in English (one place, for translations later). The title says what happened, the body
 * only what the title doesn't (owner's decision 2026-12-24); there is always one: ntfy and Apprise need it. Places by
 * name only, like routes in the web app (owner's decision: no country codes). `url`: the page it links to, if any.
 * `visitor`: for a share page's visitors, who get no passage outlook: "left" says when the boat will be there.
 * `clock`: writes times as on a clock ("at 14:05", clock.ts); without one they are relative ("in about 5 hours").
 */
export function messageFor(boatName: string, event: NotifyEvent, url: string | undefined, now = new Date(), visitor = false, clock?: Clock): Message {
  const m = (title: string, body: string, priority: Message['priority'], tags: string[]): Message => ({
    title,
    body,
    priority,
    tags,
    ...(url ? { url } : {}),
  })
  /** What is still to come: "around 17:00" (now at the earliest), "in about 5 hours". */
  const around = (at: Date) => (clock ? `around ${clock(new Date(Math.max(now.getTime(), roughly(at).getTime())))}` : inAbout(at.getTime() - now.getTime()))
  /** When it happened: "at 14:05"; null without a clock. */
  const at = (when: Date | undefined) => (clock && when ? `at ${clock(when)}` : null)
  /** What to expect on the passage, and when the boat is there. */
  const expect = ({ warnings, arrive }: Outlook) => {
    const alerts = alertsText(warnings, null)
    const there = arrive ? `There ${around(arrive)}.` : 'A lock or bridge on the way is closed when you get there.'
    return alerts ? `${alerts}. ${there}` : there
  }
  switch (event.kind) {
    case 'offline': {
      // where it lies and how the batteries were: whether someone has to go and look (sailor review)
      const where = whereText(event)
      const seen = !event.lastSeenAt
        ? 'Nothing received yet.'
        : clock
          ? `Last seen ${where ? `${where} ` : ''}at ${clock(event.lastSeenAt)}.`
          : `Last seen ${where ? `${where}, ` : ''}${duration(now.getTime() - event.lastSeenAt.getTime())} ago.`
      const batteries = (event.batteries ?? []).slice(0, MAX_BATTERIES).map(batteryText).join(', ')
      return m(
        `${boatName} is offline`,
        `${seen}${batteries ? ` ${capital(batteries)}.` : ''}`,
        'default',
        ['satellite'],
      )
    }
    case 'online': {
      const away = event.offlineSince ? `Was offline for ${duration((event.at ?? now).getTime() - event.offlineSince.getTime())}.` : 'Data is coming in again.'
      return m(`${boatName} is online again`, `${away}${whereSentence(event)}`, 'low', ['satellite'])
    }
    case 'departed': {
      const { destination, ahead, since } = event
      const arrive = visitor && ahead?.arrive ? `there ${around(ahead.arrive)}` : null
      const toGo = ahead ? `${nm(ahead.distance)}${arrive ? '' : ' to go'}` : null
      const way = [destination ? `to ${destination.name}` : null, toGo, arrive].filter((x) => x !== null).join(', ')
      const started = at(since)
      return m(
        event.place ? `${boatName} left ${event.place.name}` : `${boatName} is under way`,
        started ? `${event.place ? capital(started) : `Started ${started}`}.${way ? ` ${capital(way)}.` : ''}` : way ? `${capital(way)}.` : since ? (event.place ? `Under way for ${duration(now.getTime() - since.getTime())}.` : `Started ${duration(now.getTime() - since.getTime())} ago.`) : 'The boat started moving.',
        'default',
        ['sailboat'],
      )
    }
    case 'noDestination':
      return m(
        `${boatName}: no destination set`,
        'Choose one, so visitors on your share link see where to and when.',
        'low',
        ['round_pushpin'],
      )
    case 'borderCrossed': {
      const text = event.ahead ? `${nm(event.ahead.distance)} to go${event.destination ? ` to ${event.destination.name}` : ''}` : `coming from ${country(event.from)}`
      return m(
        `${boatName} is in ${country(event.to)} ${flag(event.to)}`,
        `${capital([at(event.at), text].filter((x) => x !== null).join(', '))}.`,
        'default',
        ['world_map'],
      )
    }
    case 'boundFor': {
      const { place, ahead } = event
      const outlook = visitor ? undefined : event.outlook
      const way = ahead ? `${nm(ahead.distance)} to go${ahead.arrive ? `, there ${around(ahead.arrive)}` : ''}.` : 'The destination was changed.'
      return m(
        `${place ? `Now bound for ${place.name}` : `${boatName} has a new destination`}${outlook ? `: ${levelName(outlook.level)}` : ''}`,
        // what to expect says the arrival too
        outlook ? passageBody(boatName, place, expect(outlook)) : place ? `${boatName}: ${way.charAt(0).toLowerCase()}${way.slice(1)}` : way,
        'default',
        ['round_pushpin'],
      )
    }
    case 'passageOutlook': {
      return m(
        event.place ? `To ${event.place.name}: ${levelName(event.level)}` : `${boatName}: ${levelName(event.level)} passage`,
        passageBody(boatName, event.place, expect(event)),
        'default',
        ['compass'],
      )
    }
    case 'passageWorse': {
      const alerts = alertsText(event.warnings, around)
      const there = event.arrive ? `there ${around(event.arrive)}` : 'the forecast for the rest of the way got worse'
      return m(
        `${event.place ? `To ${event.place.name}` : boatName}: ${event.raised ? `now ${levelName(event.level)}` : 'forecast worse'}`,
        passageBody(boatName, event.place, `${alerts || there}.`),
        'high',
        ['warning', 'compass'],
      )
    }
    case 'arrived': {
      const text = event.sailed ? `${nm(event.sailed.distance)} in ${duration(event.sailed.ms)}` : 'the boat lies still'
      return m(
        event.place ? `${boatName} arrived in ${event.place.name}` : `${boatName} has stopped`,
        `${capital([at(event.at), text].filter((x) => x !== null).join(', '))}.`,
        'default',
        ['anchor'],
      )
    }
    case 'batteryLow': {
      const charge = event.stateOfCharge === null ? null : `${Math.round(event.stateOfCharge * 100)} %`
      const volts = event.voltage == null ? null : `${event.voltage.toFixed(1)} V`
      const measured = at(event.at)
      return m(
        `${boatName}: ${batteryName(event.battery)} low`,
        `${[charge, volts].filter((x) => x !== null).join(', ')}${measured ? ` ${measured}` : ''}.${whereSentence(event)}`,
        'high',
        ['battery'],
      )
    }
    case 'weather': {
      // short: a phone's or Mac's banner shows about 30 characters of the title and two lines of the body
      const w = event.warning
      const when = around(new Date(w.kind === 'thunder' ? w.from : w.peakAt))
      const who = event.place ? `${boatName}, ${event.place.name}` : boatName
      const gust = w.gust === null ? null : `${Math.round(w.gust / (1852 / 3600))} kn${w.direction === null ? '' : ` ${compass(w.direction)}`}`
      return w.kind === 'gusts'
        ? m(event.stronger ? `Stronger gusts: up to ${gust}` : `Gusts up to ${gust}`, `${who}: strongest ${when}.`, 'high', ['warning', 'dash'])
        : m(`Thunderstorms expected`, `${who}: first ${when}${gust ? `, gusts ${gust}` : ''}.`, 'high', ['warning', 'zap'])
    }
  }
}
