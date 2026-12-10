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

/** The battery's id as people say it: "house battery", "starter battery", "battery 1". */
const batteryName = (id: string) => (/^\d+$/.test(id) ? `battery ${id}` : `${id} battery`)

/**
 * The text of a notification, in English (one place, for translations later). Places by name only, like
 * routes in the web app (owner's decision: no country codes). `url`: the page it links to, if any.
 */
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
    case 'departed':
      return m(
        event.place ? `${boatName} left ${event.place.name}` : `${boatName} is under way`,
        event.place ? `Under way from ${event.place.name}.` : 'The boat started moving.',
        'default',
        ['sailboat'],
      )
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
        `State of charge ${Math.round(event.stateOfCharge * 100)} %.`,
        'high',
        ['battery'],
      )
  }
}
