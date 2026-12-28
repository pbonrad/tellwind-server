/**
 * Calls to Open-Meteo, counted so a busy server stays inside its plan (the free one: 600 a minute,
 * 5,000 an hour, 10,000 a day per IP), each request at the cost Open-Meteo gives it (`callCost`; compared with its
 * `X-RateLimit-Cost` header on 2026-12-28). The marine API has a minute of its own there; hours and days are counted
 * together, as the terms are written.
 */
export type WeatherUse = 'current' | 'wind' | 'history' | 'route'
/** Which minute limit a request counts against. */
export type BudgetPool = 'weather' | 'marine'

const WINDOWS = { minute: 60_000, hour: 3_600_000, day: 86_400_000 } as const
type Window = keyof typeof WINDOWS

/**
 * What one use may take of a limit itself, whatever the others took, so a history fill never stops the routes and the
 * wind (owner's production, 2026-12-28: two long routes in a minute were refused). Over a day they add up to
 * 1 − LIVE_RESERVE. In a minute only the reserve is kept, and history stays below half.
 */
const SHARE: Record<Window, Record<WeatherUse, number>> = {
  minute: { current: 1, wind: 0.9, history: 0.5, route: 0.9 },
  hour: { current: 1, wind: 0.35, history: 0.25, route: 0.5 },
  day: { current: 1, wind: 0.25, history: 0.25, route: 0.35 },
}
/** Share of each limit that only the live weather may use. */
const LIVE_RESERVE: Record<Window, number> = { minute: 0.1, hour: 0.15, day: 0.15 }

/** Open-Meteo's own weight: more than 10 variables count proportionally more, and so do more than 14 days, for each location, at least 1. */
export function callCost(locations: number, variables: number, days = 1): number {
  return locations * Math.max(1, (variables / 10) * Math.max(1, days / 14))
}

type Costs = Partial<Record<BudgetPool, number>>
type Used = Record<WeatherUse, number>

export class BudgetExceeded extends Error {
  constructor(use: WeatherUse, limit: Window) {
    super(`Open-Meteo call budget used up (${use}, limit per ${limit})`)
  }
}

export interface BudgetOptions {
  now?: () => number
  /** Told of the first refusal of a use in each window, with what every use has taken of it. */
  log?: { warn(obj: object, msg: string): void }
}

export class CallBudget {
  readonly #limits: Record<Window, number>
  readonly #now: () => number
  readonly #log: BudgetOptions['log']
  readonly #used = new Map<string, { start: number; by: Used }>()
  /** The window's start by use and window already logged. */
  readonly #told = new Map<string, number>()

  /** `perDay`: the plan's daily calls; the hour and minute limits follow the free plan's proportions. */
  constructor(perDay = 10_000, opts: BudgetOptions = {}) {
    this.#limits = { day: perDay, hour: perDay / 2, minute: perDay * 0.06 }
    this.#now = opts.now ?? Date.now
    this.#log = opts.log
  }

  #usedIn(key: string, start: number): Used {
    const u = this.#used.get(key)
    return u && u.start === start ? u.by : { current: 0, wind: 0, history: 0, route: 0 }
  }

  /** The counters a request touches: a minute for each API, one hour, one day. */
  #counters(costs: Costs, now: number) {
    const total = Object.values(costs).reduce((s, c) => s + c, 0)
    const minutes = (Object.entries(costs) as Array<[BudgetPool, number]>).map(([pool, calls]) => ({ window: 'minute' as Window, key: `minute ${pool}`, calls }))
    return [...minutes, { window: 'hour' as Window, key: 'hour', calls: total }, { window: 'day' as Window, key: 'day', calls: total }].map((c) => {
      const start = Math.floor(now / WINDOWS[c.window]) * WINDOWS[c.window]
      return { ...c, start, by: this.#usedIn(c.key, start) }
    })
  }

  #refusal(costs: Costs, use: WeatherUse, now: number) {
    // the longest first: that one says how long to wait
    return this.#counters(costs, now)
      .reverse()
      .find(({ window, calls, by }) => {
        const limit = this.#limits[window]
        const all = Object.values(by).reduce((s, n) => s + n, 0)
        const room = use === 'current' ? limit : limit * (1 - LIVE_RESERVE[window])
        // a hair of tolerance: the costs are sums of tenths
        return by[use] + calls > limit * SHARE[window][use] + 1e-6 || all + calls > room + 1e-6
      })
  }

  /** May `use` spend these calls now? */
  allows(costs: Costs, use: WeatherUse): boolean {
    return !this.#refusal(costs, use, this.#now())
  }

  /** Books all of `costs` for `use`, or throws BudgetExceeded without booking any. */
  take(costs: Costs, use: WeatherUse): void {
    const now = this.#now()
    const refused = this.#refusal(costs, use, now)
    if (refused) {
      const told = `${use} ${refused.key}`
      if (this.#told.get(told) !== refused.start) {
        this.#told.set(told, refused.start)
        const used = Object.fromEntries(Object.entries(refused.by).map(([k, n]) => [k, Math.round(n)]))
        this.#log?.warn({ use, limit: refused.key, of: this.#limits[refused.window], asked: Math.round(refused.calls), used }, 'Open-Meteo call budget: refused')
      }
      throw new BudgetExceeded(use, refused.window)
    }
    for (const { key, start, by, calls } of this.#counters(costs, now)) this.#used.set(key, { start, by: { ...by, [use]: by[use] + calls } })
  }
}
