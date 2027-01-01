import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { ForecastStep, WeatherNow } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { WindArrow } from '../components/WindArrow.tsx'
import { formatDayParts, formatTime } from '../format/time.ts'
import { format, measure, unitOf, type Quantity } from '../format/units.ts'
import { t, type MessageKey } from '../i18n/index.ts'
import { ForecastCharts } from './ForecastCharts.tsx'
import { bandPath, dayStart, hourTiles, isMarked, forecastDays, HOUR, linePath, maxOf, middayOf, minOf, nowStep, rainOf, temperatureColor, type CurvePoint, type Day, type Period } from './forecastDays.ts'

const TOPICS = ['temperature', 'rain', 'wind', 'waves'] as const
type Topic = (typeof TOPICS)[number]
const TOPIC_KEY = 'tellwind.forecastTopic'

/** The chosen topic, remembered in the browser; Temperature on the first visit (owner's decision). */
function storedTopic(): Topic {
  try {
    const v = localStorage.getItem(TOPIC_KEY)
    return TOPICS.find((x) => x === v) ?? 'temperature'
  } catch {
    return 'temperature'
  }
}

/** Hours shown one by one, above the days. */
const HOURS = 24
/** In the Temperature topic, a rain chance below this is not worth a word. */
const RAIN_SHOWN = 0.2
/** The least each scale reaches to, so a calm or dry week looks calm and dry: 10 kn, 0.5 m, 6 mm in 3 hours. */
const WIND_SCALE = 5.14
const WAVE_SCALE = 0.5
const RAIN_SCALE = 6

/** The chart on top when a topic's hour or day opens the charts. */
const CHART_OF: Record<Topic, MessageKey> = { temperature: 'forecast.temperature', rain: 'forecast.rainChance', wind: 'weather.wind', waves: 'weather.waves' }

/** The raindrop drawn before a chance of rain (here and in the map's weather popup). */
export function RainDrop() {
  return (
    <svg className="rain-drop" width="9" height="12" viewBox="0 0 9 12" aria-hidden="true">
      <path d="M4.5 1C3 3.6 1 5.8 1 7.9a3.5 3.5 0 0 0 7 0C8 5.8 6 3.6 4.5 1z" fill="currentColor" />
    </svg>
  )
}

const Hidden = ({ children }: { children: ReactNode }) => <span className="visually-hidden">{children}</span>

function TopicIcon({ topic }: { topic: Topic }) {
  if (topic === 'temperature') return <WeatherIcon icon="02d" size={20} />
  if (topic === 'rain') return <RainDrop />
  if (topic === 'wind') return <Icon name="wind" size={18} />
  return <WaveGlyph />
}

/** A raindrop before the chance of rain, so the bare percentage reads as one. */
function RainChance({ chance }: { chance: number }) {
  return (
    <span className={chance > 0 ? 'forecast-rain' : 'forecast-rain muted'}>
      <RainDrop />
      <Hidden>{t('forecast.rainChance')}: </Hidden>
      {format('percent', chance)}
    </span>
  )
}

/** The arrow of a wind or of waves; the direction in words for screen readers. */
function From({ from }: { from: number | null }) {
  if (from === null) return null
  return (
    <span className="forecast-from">
      <WindArrow from={from} />
      <Hidden>
        {t('weather.from')} {format('bearing', from)}{' '}
      </Hidden>
    </span>
  )
}

/** "15°": the unit is in the line under the title. */
const degrees = (k: number | null) => {
  const { value } = measure('temperature', k, 0)
  return k === null ? value : `${value}°`
}

/** An hour's value with its unit small beside it, so "3.4 mm" leaves room to the next column (owner's wish). */
function HourValue({ quantity, si, digits }: { quantity: Quantity; si: number | null; digits?: number }) {
  const { value, unit } = measure(quantity, si, digits)
  return (
    <span className="forecast-value">
      {value}
      {si !== null ? <span className="forecast-unit"> {unit}</span> : null}
    </span>
  )
}

/** "12–17 kn", or "12 kn" when both round to the same. */
function range(quantity: Quantity, low: number | null, high: number | null, digits: number): string {
  const a = measure(quantity, low, digits)
  return low === null || high === null || a.value === measure(quantity, high, digits).value ? format(quantity, high, digits) : `${a.value}–${format(quantity, high, digits)}`
}

/** Wind (with its gusts as a band above) or waves as a small curve, stretched over its box. */
function Curve({ points, top }: { points: CurvePoint[]; top: number }) {
  return (
    <svg className="forecast-curve" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <path className="forecast-curve-gusts" d={bandPath(points, top)} />
      <path className="forecast-curve-line" d={linePath(points, top)} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/**
 * The forecast like Apple Weather's (owner's wish, 0.27): a switch of symbols (Temperature, Rain, Wind, at sea Waves)
 * changes both the next 24 hours in 3-hour steps and the row per day, each topic with its own drawing; all days share
 * one scale. An hour or a day shows the charts of all topics, the chosen one's first, in the list's place (owner's decision: not over the map in a
 * pop-up, no List / Chart switch), "‹ Forecast" or Escape brings the list back. Times in the browser's time zone, like everywhere.
 * `current`: the weather now, the first column. `earlier`: the steps before it, which make today's row a whole day (its past dimmed). `marked`: when there are gusts or thunderstorms the owner wants to be warned about.
 */
export function Forecast({
  steps,
  earlier = [],
  current,
  now,
  timeZone,
  marked = [],
}: {
  steps: ForecastStep[]
  earlier?: ForecastStep[]
  current?: WeatherNow['current']
  now: Date
  timeZone?: string
  marked?: Period[]
}) {
  const [chosen, setChosen] = useState<Topic>(storedTopic)
  /** The time whose charts are open; null = the list. */
  const [chartsAt, setChartsAt] = useState<string | null>(null)
  const top = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  /** What opened the charts, and how far everything around it was scrolled: as before when the list is back. */
  const left = useRef<{ opener: HTMLElement; scrolled: Array<[Element, number, number]> } | null>(null)
  const chartsOpen = chartsAt !== null
  useEffect(() => {
    if (chartsOpen) {
      back.current?.focus({ preventScroll: true })
      top.current?.scrollIntoView?.({ block: 'start' }) // the charts take the room there is
    } else if (left.current) {
      const { opener, scrolled } = left.current
      left.current = null
      opener.focus({ preventScroll: true })
      for (const [el, x, y] of scrolled) el.scrollTo?.(x, y)
    }
  }, [chartsOpen])
  useEffect(() => {
    if (!chartsOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // a dialog over the page keeps its Escape; one the forecast is in (a point's weather) closes with the next
      if ([...document.querySelectorAll('dialog[open]')].some((d) => !d.contains(top.current))) return
      e.preventDefault()
      setChartsAt(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [chartsOpen])
  const ahead = steps.filter((s) => Date.parse(s.ts) > now.getTime())
  const hours = ahead.filter((s) => Date.parse(s.ts) <= now.getTime() + HOURS * HOUR)
  if (!hours.length) return null
  const present = current ? nowStep(current, now) : null
  // a step of `steps` may have passed since the weather was fetched
  const past = [...earlier, ...steps].filter((s) => Date.parse(s.ts) <= now.getTime())
  const days = forecastDays(ahead, present, now, timeZone, past)
  const all = [...past, ...(present ? [present] : []), ...ahead]
  // the scales: what the rows show, not yesterday
  const shown = days.flatMap((d) => d.steps).concat(ahead)
  const atSea = ahead.some((s) => s.waveHeight !== null)
  // a stored "waves" inland: Temperature, the choice itself stays
  const topic = chosen === 'waves' && !atSea ? 'temperature' : chosen
  const choose = (v: Topic) => {
    setChosen(v)
    try {
      localStorage.setItem(TOPIC_KEY, v)
    } catch {
      // private mode: the choice lasts for this page only
    }
  }
  const open = (ts: string, opener: HTMLElement) => {
    const scrolled: Array<[Element, number, number]> = []
    for (let el: Element | null = strip.current; el; el = el.parentElement) scrolled.push([el, el.scrollLeft, el.scrollTop])
    left.current = { opener, scrolled }
    setChartsAt(ts)
  }
  const curveTop = topic === 'waves' ? Math.max(WAVE_SCALE, maxOf(shown.map((s) => s.waveHeight)) ?? 0) : Math.max(WIND_SCALE, maxOf(shown.flatMap((s) => [s.windSpeed, s.windGust])) ?? 0)
  // a little room above the strongest gust
  const curveHeight = curveTop * 1.08
  const rainTop = Math.max(RAIN_SCALE, maxOf([...ahead.map(rainOf), ...days.flatMap((d) => d.rain.map((r) => r.amount))]) ?? 0)
  const low = minOf(days.flatMap((d) => d.steps.map((s) => s.temperature))) ?? 0
  const high = maxOf(days.flatMap((d) => d.steps.map((s) => s.temperature))) ?? 0
  const curvePoint = (s: ForecastStep, x: number): CurvePoint =>
    topic === 'waves' ? { x, value: s.waveHeight, gust: null } : { x, value: s.windSpeed, gust: s.windGust }

  const tiles = hourTiles(present, ahead, hours)

  const hourContent = (s: ForecastStep) => {
    switch (topic) {
      case 'temperature':
        return (
          <>
            <WeatherIcon icon={s.icon} conditionId={s.conditionId} size={38} label={s.description ?? s.condition ?? undefined} />
            <span className="forecast-under-icon">{s.precipitation !== null && s.precipitation >= RAIN_SHOWN ? <RainChance chance={s.precipitation} /> : null}</span>
            <span className="forecast-value">{degrees(s.temperature)}</span>
          </>
        )
      case 'rain':
        return (
          <>
            <span className="forecast-tank" aria-hidden="true">
              <span style={{ height: rainHeight(rainOf(s), rainTop) }} />
            </span>
            <HourValue quantity="rainAmount" si={rainOf(s) ?? (s.precipitation !== null ? 0 : null)} />
            {s.precipitation !== null ? <RainChance chance={s.precipitation} /> : null}
          </>
        )
      case 'wind':
        return (
          <>
            <From from={s.windDirection} />
            <HourValue quantity="windSpeed" si={s.windSpeed} digits={0} />
            <span className="forecast-small muted">
              {s.windGust !== null ? (
                <>
                  <Hidden>{t('forecast.gusts')} </Hidden>
                  {format('windSpeed', s.windGust, 0)}
                </>
              ) : null}
            </span>
          </>
        )
      case 'waves':
        return (
          <>
            <From from={s.waveDirection} />
            <HourValue quantity="waveHeight" si={s.waveHeight} />
            <span className="forecast-small muted">{s.wavePeriod !== null ? format('period', s.wavePeriod) : null}</span>
          </>
        )
    }
  }

  const dayContent = (d: Day) => {
    if (topic === 'temperature') {
      const midday = middayOf(d, timeZone)
      const chance = maxOf(d.rain.map((r) => r.chance))
      const min = minOf(d.steps.map((s) => s.temperature))
      const max = maxOf(d.steps.map((s) => s.temperature))
      const at = (k: number) => (high > low ? ((k - low) / (high - low)) * 100 : 0)
      return (
        <>
          <span className="forecast-day-icon">
            <WeatherIcon icon={midday.icon} conditionId={midday.conditionId} size={26} label={midday.description ?? midday.condition ?? undefined} />
            {chance !== null && chance >= RAIN_SHOWN ? <RainChance chance={chance} /> : null}
          </span>
          <span className="forecast-low muted">
            <Hidden>{t('forecast.lowest')} </Hidden>
            {degrees(min)}
          </span>
          <span className="forecast-bar" aria-hidden="true">
            {min !== null && max !== null ? (
              <span style={{ left: `${at(min)}%`, right: `${100 - at(max)}%`, background: `linear-gradient(90deg, ${temperatureColor(min)}, ${temperatureColor(max)})` }} />
            ) : null}
            {d.today && present?.temperature != null ? <i className="forecast-dot" style={{ left: `${at(present.temperature)}%`, top: '50%' }} /> : null}
          </span>
          <span className="forecast-high">
            <Hidden>{t('forecast.highest')} </Hidden>
            {degrees(max)}
          </span>
        </>
      )
    }
    if (topic === 'rain') {
      const chance = maxOf(d.rain.map((r) => r.chance))
      return (
        <>
          <span className="forecast-cells" aria-hidden="true">
            {d.rain.map((r, i) => (
              <span key={i} className={r.now ? 'forecast-cell-now' : d.today && i < d.rain.findIndex((x) => x.now) ? 'forecast-cell-past' : undefined}>
                <span style={{ height: rainHeight(r.amount, rainTop) }} />
              </span>
            ))}
          </span>
          <span className="forecast-amount">
            <Hidden>{t('forecast.rainAmount')} </Hidden>
            {format('rainAmount', d.rain.reduce((sum, r) => sum + (r.amount ?? 0), 0))}
          </span>
          <span className="forecast-chance">{chance !== null ? <RainChance chance={chance} /> : null}</span>
        </>
      )
    }
    const value = (s: ForecastStep) => (topic === 'waves' ? s.waveHeight : s.windSpeed)
    const strongest = d.steps.reduce((a, s) => ((value(s) ?? -1) > (value(a) ?? -1) ? s : a))
    const start = dayStart(d.ts, timeZone)
    // the whole forecast drawn, cut off at the day's edges: the curve runs on from day to day
    const points = all.map((s) => curvePoint(s, ((Date.parse(s.ts) - start) / (24 * HOUR)) * 100)).filter((p) => p.x > -15 && p.x < 115)
    const values = d.steps.map(value)
    const gust = maxOf(d.steps.map((s) => s.windGust))
    const at = present ? value(present) : null
    return (
      <>
        <From from={topic === 'waves' ? strongest.waveDirection : strongest.windDirection} />
        <span className="forecast-day-curve" aria-hidden="true">
          <Curve points={points} top={curveHeight} />
          {d.today ? <span className="forecast-past" style={{ width: `${((now.getTime() - start) / (24 * HOUR)) * 100}%` }} /> : null}
          {d.today && at !== null ? <i className="forecast-dot" style={{ left: `${((now.getTime() - start) / (24 * HOUR)) * 100}%`, top: `${100 - (at / curveHeight) * 100}%` }} /> : null}
        </span>
        <span className="forecast-day-range">
          <span>{topic === 'waves' ? range('waveHeight', minOf(values), maxOf(values), 1) : range('windSpeed', minOf(values), maxOf(values), 0)}</span>
          {topic === 'wind' && gust !== null ? (
            <span className="forecast-small muted">
              {t('forecast.gusts')} {format('windSpeed', gust, 0)}
            </span>
          ) : null}
          {topic === 'waves' && strongest.wavePeriod !== null ? <span className="forecast-small muted">{t('forecast.wavePeriod', { period: format('period', strongest.wavePeriod) })}</span> : null}
        </span>
      </>
    )
  }

  return (
    <section className="forecast" data-topic={topic} aria-label={t('forecast.title')}>
      <div className="forecast-top" ref={top}>
        {chartsOpen ? (
          <button type="button" className="forecast-back" ref={back} onClick={() => setChartsAt(null)}>
            <Icon name="back" size={16} />
            {t('forecast.title')}
          </button>
        ) : (
          <div>
            <h3 className="section-label">{t('forecast.title')}</h3>
            <p className="forecast-hint muted">{t(`forecast.hint.${topic}`, { unit: unitOf('temperature') })}</p>
          </div>
        )}
        {/* the charts show every topic: nothing to switch */}
        {chartsOpen ? null : (
          <div className="segmented" role="group" aria-label={t('forecast.topics')}>
            {TOPICS.filter((x) => x !== 'waves' || atSea).map((x) => (
              <button key={x} type="button" aria-pressed={topic === x} aria-label={t(`forecast.topic.${x}`)} title={t(`forecast.topic.${x}`)} onClick={() => choose(x)}>
                <TopicIcon topic={x} />
              </button>
            ))}
          </div>
        )}
      </div>
      {/* hidden, not gone: the list comes back as it was left */}
      <div hidden={chartsOpen}>
        <div className="forecast-hours" ref={strip}>
          <div className="forecast-strip" style={{ '--columns': tiles.length } as CSSProperties}>
            <ol aria-label={t('forecast.hours')}>
              {tiles.map(({ step: s, end }) => {
                const warned = isMarked(s.ts, end, marked)
                return (
                  <li key={s.ts}>
                    {/* the charts have a step's rain at its end */}
                    <button type="button" className={warned ? 'forecast-warned' : undefined} onClick={(e) => open(topic === 'rain' ? end : s.ts, e.currentTarget)}>
                      <span className="forecast-time">
                        {s.ts === present?.ts ? t('forecast.now') : formatTime(s.ts, timeZone)}
                        {/* gusts above the limit or a thunderstorm (owner and crew dashboard) */}
                        {warned ? <Hidden>, {t('warning.title')}</Hidden> : null}{' '}
                      </span>
                      {hourContent(s)}
                    </button>
                  </li>
                )
              })}
            </ol>
            {topic === 'wind' || topic === 'waves' ? (
              <div className="forecast-strip-curve" aria-hidden="true">
                <Curve points={tiles.map(({ step: s }, i) => curvePoint(s, ((i + 0.5) / tiles.length) * 100))} top={curveHeight} />
              </div>
            ) : null}
          </div>
        </div>
        {days.length ? (
          <ul className="forecast-days" aria-label={t('forecast.days')}>
            {days.map((d) => (
              <li key={d.key}>
                <button type="button" onClick={(e) => open(d.ts, e.currentTarget)}>
                  <span className="forecast-day">
                    {d.today ? (
                      t('forecast.today')
                    ) : (
                      <>
                        {formatDayParts(d.ts, timeZone)[0]} <span className="forecast-small muted">{formatDayParts(d.ts, timeZone)[1]}</span>
                      </>
                    )}{' '}
                  </span>
                  {dayContent(d)}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {chartsOpen ? (
        <ForecastCharts steps={ahead} marked={marked} focus={Math.max(0, ahead.findIndex((s) => s.ts >= chartsAt))} first={CHART_OF[topic]} {...(timeZone ? { timeZone } : {})} />
      ) : null}
    </section>
  )
}

/** A rain column's height; a little rain still shows. */
const rainHeight = (mm: number | null, top: number) => (mm ? `${Math.max(6, (mm / top) * 100)}%` : '0')

/** Two small waves (the words are there for screen readers). */
function WaveGlyph() {
  return (
    <svg className="wave-glyph" width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
      <path d="M1 4c2-2.5 3.5-2.5 5 0s3 2.5 5 0 3-2.5 4 0M1 8.5c2-2.5 3.5-2.5 5 0s3 2.5 5 0 3-2.5 4 0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}
