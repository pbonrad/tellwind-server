import { api } from '../api/client.ts'
import { t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'

/**
 * Web Push in the browser (release 0.14): one service worker (`/sw.js`, notifications only, no caching) and
 * one push subscription per browser, used for every boat and share link it chose.
 */
export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

/** iPhone and iPad offer Web Push only to the app added to the home screen (iOS 16.4+). */
export function needsHomeScreen(): boolean {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const standalone = (navigator as { standalone?: boolean }).standalone === true || window.matchMedia?.('(display-mode: standalone)').matches
  return ios && !standalone
}

export type Permission = NotificationPermission | 'unsupported'

export function permission(): Permission {
  return pushSupported() ? Notification.permission : 'unsupported'
}

/** This browser's subscription, if it has one. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null
  const reg = await navigator.serviceWorker.getRegistration('/')
  return reg ? reg.pushManager.getSubscription() : null
}

const fromBase64Url = (s: string) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

/**
 * Asks for permission (only from a click), registers the service worker and subscribes with the server's
 * key. A subscription made for another key (a new server) is replaced. Throws when permission is refused.
 */
export async function subscribe(): Promise<PushSubscription> {
  const granted = await Notification.requestPermission()
  if (granted !== 'granted') throw new PermissionError(granted)
  await browser(navigator.serviceWorker.register('/sw.js', { scope: '/' }))
  const reg = await navigator.serviceWorker.ready
  const { publicKey } = await api('getPushKey')
  const key = fromBase64Url(publicKey)
  const existing = await reg.pushManager.getSubscription()
  if (existing) {
    const used = existing.options.applicationServerKey
    if (used && sameKey(new Uint8Array(used), key)) return existing
    await existing.unsubscribe()
  }
  return browser(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))
}

const sameKey = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])

export class PermissionError extends Error {
  readonly permission: NotificationPermission
  constructor(permission: NotificationPermission) {
    super(`Notifications ${permission}`)
    this.permission = permission
  }
}

/** The browser itself refused or failed while turning on, after the permission; `cause` is its own error. */
export class PushError extends Error {}

const browser = <T>(step: Promise<T>): Promise<T> =>
  step.catch((cause: unknown) => {
    throw new PushError('push', { cause })
  })

/** What went wrong with notifications, in plain words with a next step: never the browser's own text (UX review U18). */
export function pushErrorText(err: unknown): string {
  // the question closed without an answer is no refusal: it can be asked again
  if (err instanceof PermissionError) return t(err.permission === 'denied' ? 'notify.denied' : 'notify.notAllowed')
  if (!(err instanceof PushError)) return errorText(err)
  const name = (err.cause as { name?: string } | undefined)?.name
  // "Registration failed - permission denied", "Registration failed - push service error"
  return t(name === 'NotAllowedError' ? 'notify.denied' : name === 'AbortError' ? 'notify.noService' : 'notify.failed')
}

/** The JSON the server takes (`PushInput.subscription`). */
export function subscriptionJson(sub: PushSubscription): { endpoint: string; keys: { p256dh: string; auth: string } } {
  const json = sub.toJSON()
  return { endpoint: sub.endpoint, keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' } }
}
