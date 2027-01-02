import { useEffect, useState } from 'react'
import type { Latest, UserBoat } from '../api/schema.gen.ts'
import { onBoardAddress } from './address.ts'
import { isLive, newStream, ownLatest, receive, shipsOf, SUBSCRIPTIONS, type Ship } from './signalk.ts'

/** `off`: no address on this device. `quiet`: connected, but no instrument sends. `other`: another boat answers. */
export type OnBoardState = 'off' | 'connecting' | 'live' | 'quiet' | 'other' | 'unreachable'
export interface OnBoard {
  state: OnBoardState
  /** The boat now and the ships around it, each second while `live`; null otherwise. */
  live: { latest: NonNullable<Latest>; ships: Ship[] } | null
}

const OFF: OnBoard = { state: 'off', live: null }
const TICK_MS = 1_000
const FIRST_RETRY_MS = 2_000
const MAX_RETRY_MS = 30_000
/** An address that doesn't answer (ashore) is given up after this. */
const OPEN_MS = 8_000
/** A connection silent for this long is taken for dead: a lost Wi-Fi closes nothing. */
const SILENT_MS = 30_000

/** Keeps a connection to the boat's Signal K and says once a second what it shows. Returns what ends it. */
export function openLink(address: string, signalkId: string | null, say: (now: OnBoard) => void): () => void {
  let socket: WebSocket | undefined
  let stream = newStream()
  let state: OnBoardState = 'connecting'
  let heard = 0
  let delay = FIRST_RETRY_MS
  let retry: ReturnType<typeof setTimeout> | undefined
  let giveUp: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const become = (next: OnBoardState) => {
    if (state === next) return
    state = next
    say({ state, live: null })
  }
  const drop = () => {
    clearTimeout(giveUp)
    const old = socket
    socket = undefined
    old?.close()
  }
  const lost = () => {
    drop()
    if (stopped) return
    become('unreachable')
    clearTimeout(retry)
    retry = setTimeout(connect, delay)
    delay = Math.min(delay * 2, MAX_RETRY_MS)
  }
  function connect() {
    drop()
    clearTimeout(retry)
    stream = newStream()
    let mine: WebSocket
    try {
      mine = new WebSocket(`${address.replace(/^https:/, 'wss:')}/signalk/v1/stream?subscribe=none`)
    } catch {
      return lost()
    }
    socket = mine
    giveUp = setTimeout(lost, OPEN_MS)
    mine.onopen = () => {
      if (socket !== mine) return
      clearTimeout(giveUp)
      heard = Date.now()
    }
    mine.onmessage = (e) => {
      if (socket !== mine || state === 'other') return
      heard = Date.now()
      let message: unknown
      try {
        message = JSON.parse(String(e.data))
      } catch {
        return
      }
      const known = stream.self
      receive(stream, message, heard)
      if (known || !stream.self) return
      // the greeting: only this boat's own values are ever shown as its own
      if (!signalkId || stream.self !== `vessels.${signalkId}`) return become('other')
      delay = FIRST_RETRY_MS
      for (const s of SUBSCRIPTIONS) mine.send(JSON.stringify(s))
    }
    mine.onclose = () => {
      if (socket === mine) lost()
    }
  }
  const tick = setInterval(() => {
    if (!socket || !stream.self || state === 'other') return
    const now = Date.now()
    if (now - heard > SILENT_MS) return lost()
    if (!isLive(stream, now)) return become('quiet')
    state = 'live'
    say({ state, live: { latest: ownLatest(stream, now), ships: shipsOf(stream, now) } })
  }, TICK_MS)
  // back in the app or on the boat's Wi-Fi: at once, not after the delay
  const again = () => {
    if (document.visibilityState === 'hidden' || state === 'other') return
    if (state === 'live' && Date.now() - heard < 3 * TICK_MS) return
    delay = FIRST_RETRY_MS
    connect()
  }
  document.addEventListener('visibilitychange', again)
  window.addEventListener('online', again)
  connect()
  return () => {
    stopped = true
    clearInterval(tick)
    clearTimeout(retry)
    document.removeEventListener('visibilitychange', again)
    window.removeEventListener('online', again)
    drop()
  }
}

/** The boat's own Signal K while this device reaches it (Settings → Connections). Never on share pages. */
export function useOnBoard(boat: Pick<UserBoat, 'id' | 'signalkId' | 'source'>): OnBoard {
  const [now, setNow] = useState<{ boat: string; on: OnBoard }>({ boat: boat.id, on: OFF })
  const [address] = useState(onBoardAddress)
  const { id, signalkId, source } = boat
  useEffect(() => {
    if (!address || source !== 'signalk') return
    setNow({ boat: id, on: { state: 'connecting', live: null } })
    return openLink(address, signalkId, (on) => setNow({ boat: id, on }))
  }, [address, id, signalkId, source])
  return now.boat === id && address && source === 'signalk' ? now.on : OFF
}

/** Has the Tellwind server been out of reach for a while? Not at every short break of its stream. */
export function useServerGone(live: 'connecting' | 'live' | 'offline'): boolean {
  const [gone, setGone] = useState(false)
  useEffect(() => {
    if (live === 'live') return setGone(false)
    const timer = setTimeout(() => setGone(true), 10_000)
    return () => clearTimeout(timer)
  }, [live === 'live']) // eslint-disable-line react-hooks/exhaustive-deps
  return gone
}
