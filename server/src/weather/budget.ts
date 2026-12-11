/**
 * Calls to Open-Meteo, counted so a busy server stays inside its plan (the free one: 600 a minute,
 * 5,000 an hour, 10,000 a day per IP). Each location counts as at least one call; requests with more than
 * 10 variables count proportionally more (Open-Meteo's own rule). Uses have shares of every limit, so the
 * wind overlay or a history fill never leave the live weather without calls.
 */
export type WeatherUse = 'current' | 'wind' | 'history' | 'route'

/** Share of each limit a use may take (together with what the others already took). */
const SHARE: Record<WeatherUse, number> = { current: 1, wind: 0.3, history: 0.5, route: 0.3 }

const WINDOWS = { minute: 60_000, hour: 3_600_000, day: 86_400_000 } as const
type Window = keyof typeof WINDOWS

export class BudgetExceeded extends Error {
  constructor(use: WeatherUse) {
    super(`Open-Meteo call budget used up (${use})`)
  }
}

/** Open-Meteo counts a request with more than 10 variables as more than one call per location. */
export function callCost(locations: number, variables: number): number {
  return locations * Math.max(1, variables / 10)
}

export class CallBudget {
  readonly #limits: Record<Window, number>
  readonly #now: () => number
  readonly #used = new Map<Window, { start: number; calls: number }>()

  /** `perDay`: the plan's daily calls; the hour and minute limits follow the free plan's proportions. */
  constructor(perDay = 10_000, now: () => number = Date.now) {
    this.#limits = { day: perDay, hour: perDay / 2, minute: perDay * 0.06 }
    this.#now = now
  }

  #usedIn(w: Window, now: number): number {
    const start = Math.floor(now / WINDOWS[w]) * WINDOWS[w]
    const u = this.#used.get(w)
    return u && u.start === start ? u.calls : 0
  }

  /** May `use` spend `calls` now? */
  allows(calls: number, use: WeatherUse): boolean {
    const now = this.#now()
    return (Object.keys(WINDOWS) as Window[]).every((w) => this.#usedIn(w, now) + calls <= this.#limits[w] * SHARE[use])
  }

  /** Books `calls` for `use`, or throws BudgetExceeded without booking. */
  take(calls: number, use: WeatherUse): void {
    if (!this.allows(calls, use)) throw new BudgetExceeded(use)
    const now = this.#now()
    for (const w of Object.keys(WINDOWS) as Window[]) {
      const start = Math.floor(now / WINDOWS[w]) * WINDOWS[w]
      this.#used.set(w, { start, calls: this.#usedIn(w, now) + calls })
    }
  }
}
