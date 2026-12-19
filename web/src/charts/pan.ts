/**
 * Telling a drag that moves a route's departure from pointing at a moment (2026-12-19, owner's decision): a mouse
 * pressed and moved sideways pans (hovering still points); a finger swiped sideways pans, held still a moment and then
 * slid it scrubs the crosshair, lifted without moving it taps; a finger moving up or down is the page scrolling.
 */
export type PanState = 'pending' | 'pan' | 'scrub' | 'none'

/** How far a mouse moves (px) before a press becomes a drag. */
export const MOUSE_SLOP = 4
/** How far a finger moves (px) before it counts as moving. */
export const TOUCH_SLOP = 8
/** How long a finger rests (ms) before it scrubs instead of panning. */
export const HOLD_MS = 350

export interface PanGesture {
  readonly state: PanState
  /** Sideways distance from where it started (px; left negative). */
  readonly dx: number
  move(x: number, y: number, ms: number): PanState
  /** The time now: a finger that rested long enough scrubs. */
  hold(ms: number): PanState
}

/** A gesture from a pointer pressed at (x, y) at `ms`; `pointerType` as in `PointerEvent`. */
export function panGesture(pointerType: string, x: number, y: number, ms: number): PanGesture {
  const touch = pointerType !== 'mouse'
  let state: PanState = 'pending'
  let dx = 0
  return {
    get state() {
      return state
    },
    get dx() {
      return dx
    },
    move(mx, my, now) {
      dx = mx - x
      if (state !== 'pending') return state
      const ax = Math.abs(dx)
      const ay = Math.abs(my - y)
      if (!touch) {
        if (Math.max(ax, ay) >= MOUSE_SLOP) state = ax >= ay ? 'pan' : 'none'
        return state
      }
      if (now - ms >= HOLD_MS) state = 'scrub'
      else if (Math.max(ax, ay) >= TOUCH_SLOP) state = ax > ay ? 'pan' : 'none'
      return state
    },
    hold(now) {
      if (touch && state === 'pending' && now - ms >= HOLD_MS) state = 'scrub'
      return state
    },
  }
}

/**
 * Whole hours a sideways drag of `dx` px moves the departure over a plot `width` px wide showing `span` seconds:
 * the curves follow the pointer, so dragging them left shows later hours (a later departure, positive).
 */
export function panHours(dx: number, width: number, span: number): number {
  if (width <= 0 || span <= 0) return 0
  const hours = Math.round((-dx / width) * (span / 3600))
  return hours === 0 ? 0 : hours // no −0
}
