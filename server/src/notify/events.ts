import type { Place } from '../tracks/geocode.ts'
import type { WeatherWarningDto } from '../weather/warnings.ts'

/**
 * Notifications (release 0.14): what can happen to a boat. Owner and crew may get every kind; visitors on
 * share pages only `departed` and `arrived` (owner's decision).
 */
export type NotifyEvent =
  | { kind: 'offline'; lastSeenAt: Date | null }
  | { kind: 'online' }
  | { kind: 'departed'; place: Place | null; destination?: Place | null }
  | { kind: 'arrived'; place: Place | null }
  | { kind: 'batteryLow'; battery: string; stateOfCharge: number }
  | { kind: 'weather'; warning: WeatherWarningDto; place?: Place | null }
  /** Release 0.15: left without a destination while visitors follow a share link (notify/watch.ts). */
  | { kind: 'noDestination' }

export type NotifyKind = NotifyEvent['kind']
export const NOTIFY_KINDS: readonly NotifyKind[] = ['offline', 'online', 'departed', 'arrived', 'batteryLow', 'weather', 'noDestination']
/** The kinds visitors on share pages may get. */
export const VISITOR_KINDS: readonly NotifyKind[] = ['departed', 'arrived']

/** The dashboard's query for an event's link: the Weather tab for warnings, the destination picker for the reminder. */
export function linkQuery(kind: NotifyKind): string {
  return kind === 'weather' ? '?tab=weather' : kind === 'noDestination' ? '?destination=1' : ''
}

/** A low battery: state of charge below this (ratio, like the dashboard's `socLevel` "low"). */
export const BATTERY_LOW = 0.3
/** … and notified again only after it was charged above this. */
export const BATTERY_RECOVERED = 0.35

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
}

/**
 * The events between what was notified and the boat now, and the state to keep. Pure; places are left null
 * and filled in by the caller (watch.ts), so a place is looked up only when an event needs it. Without a previous
 * state nothing is sent (a new boat, or the first run after the update): it is only recorded.
 * - offline / online: "online" only after an "offline" was sent.
 * - departed: still → moving, once a track under way exists; until then the change waits (state kept).
 * - arrived: moving → still (also by "Mark as moored"), also offline: `moving` comes from the newest snapshot,
 *   so a boat that went silent under way stays moving until data shows it still.
 * - batteryLow: per battery below BATTERY_LOW, once until it is above BATTERY_RECOVERED again; only while
 *   online (an offline boat's values are old). A battery that stops reporting keeps its state.
 */
export function diffAlerts(prev: AlertState | undefined, now: AlertSnapshot): { state: AlertState; events: NotifyEvent[] } {
  const lowNow = Object.entries(now.batteries)
    .filter(([, soc]) => soc < BATTERY_LOW)
    .map(([id]) => id)
  if (!prev) {
    return { state: { online: now.online, moving: now.moving, batteryLow: now.online ? lowNow.sort() : [] }, events: [] }
  }
  const events: NotifyEvent[] = []
  const state: AlertState = { ...prev, batteryLow: [...prev.batteryLow] }

  if (prev.online && !now.online) events.push({ kind: 'offline', lastSeenAt: now.lastSeenAt })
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
    for (const [id, soc] of Object.entries(now.batteries)) {
      const notified = state.batteryLow.includes(id)
      if (soc < BATTERY_LOW && !notified) {
        events.push({ kind: 'batteryLow', battery: id, stateOfCharge: soc })
        state.batteryLow.push(id)
      } else if (soc > BATTERY_RECOVERED && notified) {
        state.batteryLow = state.batteryLow.filter((b) => b !== id)
      }
    }
    state.batteryLow.sort()
  }
  return { state, events }
}

/** Sends events somewhere (server channels, Web Push). Must not throw: a failed send is logged and dropped. */
export interface Dispatcher {
  send(boat: { id: string; name: string }, event: NotifyEvent): Promise<void>
  /** Whether anyone would get this kind for the boat (weather warnings are only fetched then). */
  wants(boatId: string, kind: NotifyKind): Promise<boolean>
}
