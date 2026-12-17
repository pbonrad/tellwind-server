/**
 * Tells a real pointer from the page scrolling under a resting one (2026-12-17, CI's phone test): when a tapped alert
 * brings the charts into view, Chrome sends pointer enter, over, out and leave events (type "mouse", even after a
 * finger) and mouse events where the pointer last was, without any move or press. Those moved or cleared the moment
 * the tap had shown. A real pointer moves or presses: only after that does pointing at a chart or a table row count,
 * and does leaving it clear the moment.
 */
export function realPointer(ms = 500) {
  let at = -Infinity
  let inside = false
  return {
    /** For `pointermove` and `pointerdown`. */
    saw: () => {
      at = performance.now()
      inside = true
    },
    /** Whether a real pointer moved or pressed just now. */
    recent: () => performance.now() - at < ms,
    /** For `pointerleave`: whether a real pointer was inside (and so leaving clears). */
    left: () => {
      const was = inside
      inside = false
      return was
    },
  }
}
