import type { Place } from '../tracks/geocode.ts'
import type { RatingWarningDto } from '../weather/rating.ts'
import type { WeatherWarningDto } from '../weather/warnings.ts'

/**
 * Notifications (release 0.14): what can happen to a boat. Owner and crew may get every kind; visitors on
 * share pages only `departed`, `arrived`, (0.23) `borderCrossed` and `boundFor` (owner's decisions).
 */
export type NotifyEvent =
  /** `batteries`: as last reported, those with a state of charge first. */
  | ({ kind: 'offline'; lastSeenAt: Date | null; batteries?: BatteryState[] } & Whereabouts)
  /** `offlineSince`: the last upload before it went offline; `at`: when it was found back online. */
  | ({ kind: 'online'; offlineSince?: Date | null; at?: Date } & Whereabouts)
  /** `since`: when the track began; `ahead`: only with a destination and near its route. */
  | { kind: 'departed'; place: Place | null; destination?: Place | null; since?: Date; ahead?: Ahead }
  /** `sailed`: the track that ended here, `at` its end. */
  | { kind: 'arrived'; place: Place | null; at?: Date; sailed?: { distance: number; ms: number } }
  /** `stateOfCharge` (ratio) when the battery reports one, else its `voltage` (sailor review S14); `at`: when that was measured. */
  | ({ kind: 'batteryLow'; at?: Date; battery: string; stateOfCharge: number | null; voltage?: number | null } & Whereabouts)
  /** `stronger`: told before in this spell, the gusts are now forecast much stronger. */
  | { kind: 'weather'; warning: WeatherWarningDto; place?: Place | null; stronger?: boolean }
  /**
   * Another destination under way (notify/bound.ts); `ahead`: near its route. `outlook`: for those who get that kind too, what to expect on the new
   * passage, in the same message.
   */
  | { kind: 'boundFor'; place: Place | null; ahead?: Ahead; outlook?: Outlook }
  /** Release 0.15: left without a destination while visitors follow a share link (notify/watch.ts). */
  | { kind: 'noDestination' }
  /** Release 0.23: under way into another country (ISO 3166-1 alpha-2; notify/watch.ts). `at`: the newest record's time. */
  | { kind: 'borderCrossed'; at?: Date; from: string; to: string; destination?: Place | null; ahead?: Ahead }
  /** What to expect on the way to the destination, right after leaving (notify/passage-alerts.ts). */
  | ({ kind: 'passageOutlook'; place: Place | null } & Outlook)
  /** The forecast for the rest of the way got worse: a higher level (`raised`) or new alerts. */
  | { kind: 'passageWorse'; place: Place | null; level: number; raised: boolean; warnings: RatingWarningDto[]; arrive?: Date | null }

/** Whether the boat lies still (missing: not known), and where. */
export interface Whereabouts {
  moored?: boolean
  place?: Place | null
}

/** The way still to go to the destination (m), and when it is there at its own speed (null: unknown). */
export interface Ahead {
  distance: number
  arrive: Date | null
}

/** How demanding the passage is; `arrive` null: a lock or bridge on the way is closed. */
export interface Outlook {
  level: number
  warnings: RatingWarningDto[]
  arrive: Date | null
}

export interface BatteryState {
  id: string
  /** Ratio. */
  stateOfCharge: number | null
  voltage: number | null
}

export type NotifyKind = NotifyEvent['kind']
/** All that owner and crew choose, per device and for the server channels (owner's decision 2027-01-01: no boxes for single kinds). */
export type NotifySwitch = 'passages' | 'boat'
export const NOTIFY_SWITCHES: readonly NotifySwitch[] = ['passages', 'boat']
/** The switch each kind belongs to; a new kind joins one of them. */
export const SWITCH_OF: Record<NotifyKind, NotifySwitch> = {
  departed: 'passages',
  passageOutlook: 'passages',
  passageWorse: 'passages',
  boundFor: 'passages',
  noDestination: 'passages',
  borderCrossed: 'passages',
  arrived: 'passages',
  offline: 'boat',
  online: 'boat',
  batteryLow: 'boat',
  weather: 'boat',
}
/** The kinds visitors on share pages get, all of them or none. */
export const VISITOR_KINDS: readonly NotifyKind[] = ['departed', 'arrived', 'borderCrossed', 'boundFor']

/** The dashboard's query for an event's link: the Weather tab for warnings, the destination picker for the reminder, the Passage tab (it opens on Ahead) for the passage. */
export function linkQuery(kind: NotifyKind): string {
  if (kind === 'weather') return '?tab=weather'
  if (kind === 'passageOutlook' || kind === 'passageWorse' || kind === 'boundFor') return '?tab=passage'
  return kind === 'noDestination' ? '?destination=1' : ''
}

/** A low battery: state of charge below this (ratio, like the dashboard's `socLevel` "low"). */
export const BATTERY_LOW = 0.3
/** … and notified again only after it was charged above this. */
export const BATTERY_RECOVERED = 0.35
/**
 * A battery without a state of charge (no battery monitor, e.g. the starter): low below this voltage, the
 * interval's average, for a 12 V battery (a lead battery at rest ≈ 20–30 %; a load pulls it lower, a charger
 * higher). A 24 V system (above `VOLTAGE_24`) doubles both values.
 */
export const VOLTAGE_LOW = 11.9
/** … and notified again only after it was above this (≈ 50–60 % at rest, or on charge). */
export const VOLTAGE_RECOVERED = 12.4
/** Above this a battery is taken for a 24 V system. */
export const VOLTAGE_24 = 18

/** Whether a battery is low / charged again: by its state of charge, else by its voltage. */
export function batteryLevel(soc: number | undefined, voltage: number | undefined): 'low' | 'recovered' | 'between' | null {
  if (soc !== undefined) return soc < BATTERY_LOW ? 'low' : soc > BATTERY_RECOVERED ? 'recovered' : 'between'
  if (voltage === undefined) return null
  const per12 = voltage > VOLTAGE_24 ? voltage / 2 : voltage
  return per12 < VOLTAGE_LOW ? 'low' : per12 > VOLTAGE_RECOVERED ? 'recovered' : 'between'
}

/** What was last notified for a boat (table boat_alerts). */
export interface AlertState {
  online: boolean
  /** null: no position known yet. */
  moving: boolean | null
  batteryLow: string[]
}

/** The boat as it is now (notify/watch.ts). */
export interface AlertSnapshot {
  online: boolean
  lastSeenAt: Date | null
  /** The status's `moving` (home harbour and moored mark taken into account); null without a position. */
  moving: boolean | null
  /** Whether detection has a track the boat is under way on (it needs 0.25 nm, so berth shifts never count). */
  underWay: boolean
  /** State of charge (ratio) per battery id that reports one, from the newest snapshot. */
  batteries: Record<string, number>
  /** Voltage per battery id, from the newest snapshot: used for batteries without a state of charge. */
  voltages?: Record<string, number>
}

/**
 * The events between what was notified and the boat now, and the state to keep. Pure; places are left null
 * and filled in by the caller (watch.ts), so a place is looked up only when an event needs it. Without a previous
 * state nothing is sent (a new boat, or the first run after the update): it is only recorded.
 * - offline / online: "online" only after an "offline" was sent.
 * - departed: still → moving, once a track under way exists; until then the change waits (state kept).
 * - arrived: moving → still (also by "Mark as moored"), also offline: `moving` comes from the newest snapshot,
 *   so a boat that went silent under way stays moving until data shows it still.
 * - batteryLow: per battery below BATTERY_LOW, once until it is above BATTERY_RECOVERED again; a battery without
 *   a state of charge by its voltage (VOLTAGE_LOW / VOLTAGE_RECOVERED); only while online (an offline boat's
 *   values are old). A battery that stops reporting keeps its state.
 */
export function diffAlerts(prev: AlertState | undefined, now: AlertSnapshot): { state: AlertState; events: NotifyEvent[] } {
  const voltages = now.voltages ?? {}
  const ids = [...new Set([...Object.keys(now.batteries), ...Object.keys(voltages)])]
  const levels = ids.map((id) => ({ id, soc: now.batteries[id], voltage: voltages[id], level: batteryLevel(now.batteries[id], voltages[id]) }))
  const lowNow = levels.filter((b) => b.level === 'low').map((b) => b.id)
  if (!prev) {
    return { state: { online: now.online, moving: now.moving, batteryLow: now.online ? lowNow.sort() : [] }, events: [] }
  }
  const events: NotifyEvent[] = []
  const state: AlertState = { ...prev, batteryLow: [...prev.batteryLow] }

  if (prev.online && !now.online) {
    const batteries = levels
      .map((b): BatteryState => ({ id: b.id, stateOfCharge: b.soc ?? null, voltage: b.voltage ?? null }))
      .sort((a, b) => Number(b.stateOfCharge !== null) - Number(a.stateOfCharge !== null) || a.id.localeCompare(b.id))
    events.push({ kind: 'offline', lastSeenAt: now.lastSeenAt, ...(now.moving === null ? {} : { moored: !now.moving }), batteries })
  }
  if (!prev.online && now.online) events.push({ kind: 'online' })
  state.online = now.online

  if (now.moving === true && prev.moving !== true && now.underWay) {
    events.push({ kind: 'departed', place: null })
    state.moving = true
  } else if (now.moving === false && prev.moving === true) {
    events.push({ kind: 'arrived', place: null })
    state.moving = false
  } else if (now.moving === false && prev.moving === null) {
    state.moving = false
  }

  if (now.online) {
    for (const { id, soc, voltage, level } of levels) {
      const notified = state.batteryLow.includes(id)
      if (level === 'low' && !notified) {
        events.push(soc !== undefined ? { kind: 'batteryLow', battery: id, stateOfCharge: soc, ...(voltage === undefined ? {} : { voltage }) } : { kind: 'batteryLow', battery: id, stateOfCharge: null, voltage: voltage! })
        state.batteryLow.push(id)
      } else if (level === 'recovered' && notified) {
        state.batteryLow = state.batteryLow.filter((b) => b !== id)
      }
    }
    state.batteryLow.sort()
  }
  return { state, events }
}

/** Only those who have another switch on (`on`), or off. */
export interface Audience {
  switch: NotifySwitch
  on: boolean
}

/** Sends events somewhere (server channels, Web Push). Must not throw: a failed send is logged and tried again by `retry`. */
export interface Dispatcher {
  send(boat: { id: string; name: string }, event: NotifyEvent, audience?: Audience): Promise<void>
  /** Whether anyone would get this kind for the boat (weather warnings are only fetched then). */
  wants(boatId: string, kind: NotifyKind): Promise<boolean>
  /** Tries again what could not be sent and is due (retry.ts); called by every run of the worker. */
  retry?(now: Date): Promise<void>
}
