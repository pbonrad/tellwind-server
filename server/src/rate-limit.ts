/**
 * Fixed one-minute window per key, in memory (one server process). A boat catching up sends its
 * batches back to back, so the limit must comfortably allow that; it guards against runaway clients.
 */
export class RateLimiter {
  readonly #limit: number
  readonly #windowMs: number
  readonly #now: () => number
  readonly #windows = new Map<string, { start: number; count: number }>()

  constructor(limitPerWindow: number, windowMs = 60_000, now: () => number = Date.now) {
    this.#limit = limitPerWindow
    this.#windowMs = windowMs
    this.#now = now
  }

  /** Counts one request. Returns `undefined` if allowed, else the seconds until the window resets. */
  hit(key: string): number | undefined {
    const now = this.#now()
    if (this.#windows.size > 10_000) this.#sweep(now)
    let w = this.#windows.get(key)
    if (!w || now - w.start >= this.#windowMs) {
      w = { start: now, count: 0 }
      this.#windows.set(key, w)
    }
    w.count++
    if (w.count <= this.#limit) return undefined
    return Math.max(1, Math.ceil((w.start + this.#windowMs - now) / 1000))
  }

  /** Like `hit`, without counting: the seconds until the window resets if the limit is used up. */
  blocked(key: string): number | undefined {
    const now = this.#now()
    const w = this.#windows.get(key)
    if (!w || now - w.start >= this.#windowMs || w.count < this.#limit) return undefined
    return Math.max(1, Math.ceil((w.start + this.#windowMs - now) / 1000))
  }

  /**
   * Gives back one counted request (still in the same window). For limits on failed attempts: count
   * each attempt before its slow check (so parallel attempts cannot all pass the check first) and
   * give it back when it succeeds.
   */
  release(key: string): void {
    const w = this.#windows.get(key)
    if (w && this.#now() - w.start < this.#windowMs && w.count > 0) w.count--
  }

  #sweep(now: number): void {
    for (const [key, w] of this.#windows) if (now - w.start >= this.#windowMs) this.#windows.delete(key)
  }
}
