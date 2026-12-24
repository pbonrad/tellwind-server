import { useId, useState } from 'react'
import type { PassageSailIndex, RouteRating } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { dayKey, formatTime, formatWeekdayTime } from '../format/time.ts'
import { format, formatDistance, measure, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { TOPICS, type Topic, type TopicSummary } from './topics.ts'

/**
 * The rating's bands, as the server's weather/rating.ts has them (`WIND_BANDS_KN`, `GUST_BANDS_KN` (0.19.1), `SEA_BANDS_M`): kept in
 * step by hand until the shared constants move to one source (maintainer review C6, with 0.19).
 */
export const KNOT = 1852 / 3600
/** Under this there is too little wind to sail (the server's `LIGHT_WIND_KN`, kept in step by hand). */
export const LIGHT_WIND_KN = 7
const WIND_BANDS_KN = [11, 17, 22, 28]
const GUST_BANDS_KN = [17, 26, 33, 42]
const SEA_BANDS_M = [0.5, 1.25, 2.5, 4]

/** A band's range in the user's units: "under 11 kn", "11 to 17 kn", "from 28 kn". */
function bandRange(edges: number[], level: number, text: (v: number) => string): string {
  const lo = edges[level - 2]
  const hi = edges[level - 1]
  if (lo === undefined) return t('rating.band.under', { value: text(hi!) })
  if (hi === undefined) return t('rating.band.from', { value: text(lo) })
  return t('rating.band.range', { from: text(lo), to: text(hi) })
}

/** What sets the level, in the user's units: "Set by wind up to 20 kn, gusts up to 33 kn and waves up to 1.4 m". */
export function setByText(setBy: NonNullable<RouteRating['setBy']>): string {
  const parts = [
    setBy.wind !== null ? t('rating.by.wind', { value: format('windSpeed', setBy.wind, 0) }) : null,
    setBy.gust !== null ? t('rating.by.gusts', { value: format('windSpeed', setBy.gust, 0) }) : null,
    setBy.waveHeight !== null ? t('rating.by.waves', { value: format('waveHeight', setBy.waveHeight) }) : null,
  ].filter((x): x is string => x !== null)
  const axes = parts.length >= 2 ? t('rating.by.and', { a: parts.slice(0, -1).join(t('rating.by.comma')), b: parts.at(-1)! }) : (parts[0] ?? '')
  const what = setBy.broken ? t(`rating.by.${setBy.broken}`, { what: axes }) : axes
  return t('rating.setBy', { what })
}

/**
 * How demanding the passage is (release 0.18, owner's decisions): "Level 3 · Sustained" in the level's colour
 * (calm to red, the route line's too) at the top of the overview; where the forecast ends before the arrival,
 * until when it is rated. Under it what set the level (0.18.1, sailor and UX review). An info button shows what
 * the level means: the bands per level in the user's units, the key to the alert marks and the line's colours
 * (phones have no hover, UX review). Nothing without a forecast.
 */
/**
 * A track's level in a track list (0.20, owner's wish 2026-12-18: compare tracks at a glance): the track page's badge,
 * dot, "Level 3" and its word, smaller and without the explanation; nothing while the level is unknown.
 */
export function LevelBadge({ level }: { level: number | null }) {
  if (level === null) return null
  return (
    <span className="rating-badge level-badge" data-level={level}>
      <span className="rating-dot" aria-hidden="true" />
      <strong>{t('rating.level', { level })}</strong>
      <span>{t(`rating.label.${level}` as 'rating.label.1')}</span>
    </span>
  )
}

/** The level beside the dashboard's destination (0.28): a tap opens the Passage tab. `what`: for screen readers. */
export function LevelButton({ level, what, onShow }: { level: number | null; what: string; onShow: () => void }) {
  if (level === null) return null
  return (
    <button type="button" className="level-button" onClick={onShow} title={t('passage.show')}>
      <span className="visually-hidden">{what}: </span>
      <LevelBadge level={level} />
    </button>
  )
}

/** A share 0..1 as a whole percent, never over 100 %: "87 %". */
export const percent = (x: number) => `${Math.round(Math.min(1, Math.max(0, x)) * 100)} %`

/** Distances under this are left out of a Sail index's reasons (a short stretch is no reason to leave later). */
const REASON_MIN_M = 926

/** Why not all of the way sails: "6.0 nm upwind", "4.0 nm with little wind", from half a mile. */
export function sailReasons(s: PassageSailIndex): string[] {
  return [
    ...(s.upwind >= REASON_MIN_M ? [t('departures.upwind', { distance: formatDistance(s.upwind) })] : []),
    ...(s.lightWind >= REASON_MIN_M ? [t('departures.lightWind', { distance: formatDistance(s.lightWind) })] : []),
  ]
}

/** The Sail index with the miles behind it, in words: "Sail index 78 % · 6.0 nm upwind" (the badge's hover and label). */
export function sailIndexText(s: PassageSailIndex): string {
  return [t('departures.sailIndex', { share: percent(s.sailIndex) }), ...sailReasons(s)].join(' · ')
}

/**
 * The Sail index beside the level, as important as it (owner's decisions 2026-12-20: on the level's line; one number in
 * place of Ideal · Sailable · Poor). The miles behind it on hover only: the alerts list them (no aria-label: not
 * allowed on a plain span, and inside a suggestion's button the visible text must stay its name).
 */
export function SailIndexBadge({ value }: { value: PassageSailIndex }) {
  const text = sailIndexText(value)
  return (
    <span className="sail-index-badge" title={text} data-low={value.sailIndex < 0.5 ? 'true' : undefined}>
      {/* the icon and the share only (owner's wish 2026-12-20); the words for screen readers and on hover */}
      <Icon name="wind" size={14} />
      <span className="visually-hidden">{t('departures.sailIndexName')} </span>
      {percent(value.sailIndex)}
    </span>
  )
}

export function RatingBadge({ rating, sailIndex }: { rating: RouteRating; sailIndex?: PassageSailIndex | null }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  if (rating.level === null) return null
  const kn = (v: number) => format('windSpeed', v * KNOT, 0)
  const m = (v: number) => format('waveHeight', v, Number.isInteger(v * 10) ? 1 : 2) // 1.25 m, not 1.3
  return (
    <div className="rating">
      <div className="rating-row">
        <p className="rating-badge" data-level={rating.level}>
          <span className="rating-dot" aria-hidden="true" />
          <strong>{t('rating.level', { level: rating.level })}</strong>
          <span>{t(`rating.label.${rating.level}` as 'rating.label.1')}</span>
          {rating.coveredUntil ? <span className="rating-covered muted">{t('rating.coveredUntil', { when: formatWeekdayTime(rating.coveredUntil) })}</span> : null}
        </p>
        {/* right beside the level, as important as it; the ⓘ after both (owner's wishes 2026-12-20: between them it looked strange) */}
        {sailIndex ? <SailIndexBadge value={sailIndex} /> : null}
        <button
          type="button"
          className="icon-button rating-info"
          aria-expanded={open}
          aria-controls={id}
          aria-label={t(sailIndex ? 'rating.explainBoth' : 'rating.explain')}
          title={t(sailIndex ? 'rating.explainBoth' : 'rating.explain')}
          onClick={() => setOpen((o) => !o)}
        >
          <Icon name="info" size={18} />
        </button>
      </div>
      {rating.setBy ? <p className="rating-set-by muted">{setByText(rating.setBy)}</p> : null}
      <div id={id} className="rating-hint muted" hidden={!open}>
        <p>{t('rating.hint')}</p>
        <ul className="rating-bands">
          {[1, 2, 3, 4, 5].map((level) => (
            <li key={level} data-level={level}>
              <span className="rating-dot" aria-hidden="true" />
              <strong>{level}</strong>
              <span>{t(`rating.label.${level}` as 'rating.label.1')}</span>
              <span className="rating-band">
                <span>{t('rating.band.wind', { range: bandRange(WIND_BANDS_KN, level, kn) })}</span> ·{' '}
                <span>{t('rating.band.gusts', { range: bandRange(GUST_BANDS_KN, level, kn) })}</span> ·{' '}
                <span>{t('rating.band.waves', { range: bandRange(SEA_BANDS_M, level, m) })}</span>
              </span>
            </li>
          ))}
        </ul>
        <p className="rating-key">
          <span>
            <span className="alert-mark counts" aria-hidden="true" /> {t('rating.key.counts')}
          </span>
          <span>
            <span className="alert-mark" aria-hidden="true" /> {t('rating.key.alert')}
          </span>
        </p>
        {sailIndex ? (
          <p>
            <strong>{t('departures.sailIndex', { share: percent(sailIndex.sailIndex) })}:</strong> {t('rating.sailIndexHint', { wind: kn(LIGHT_WIND_KN) })}
          </p>
        ) : null}
        <p>{t('rating.notForNavigation')}</p>
      </div>
    </div>
  )
}

/** A tile's value and the small line under it, in the user's units. */
export function tileText(topic: Topic, s: TopicSummary, now: Date = new Date()): { value: string; sub: string | null } | null {
  const whole = (v: number) => measure('windSpeed', v, 0).value
  switch (topic) {
    case 'wind': {
      const w = s.wind
      if (!w) return null
      return {
        value: whole(w.min) === whole(w.max) ? format('windSpeed', w.max, 0) : t('routeWeather.windRange', { min: whole(w.min), max: whole(w.max), unit: unitOf('windSpeed') }),
        sub: w.gust === null ? null : t('routeWeather.gustsValue', { speed: format('windSpeed', w.gust, 0) }),
      }
    }
    case 'waves':
      return s.waves ? { value: format('waveHeight', s.waves.max), sub: s.waves.period === null ? null : format('period', s.waves.period) } : null
    case 'current':
      return s.current ? { value: t('topic.max', { value: format('speed', s.current.max) }), sub: null } : null
    case 'rain':
      // the most in an hour always, also none (owner's wish: a chance with no amount read as a missing one)
      if (s.rain && s.rain.chance === null)
        // a recording (0.20): the most in an hour as the value, no chance
        return s.rain.amount === null ? null : { value: s.rain.amount > 0 ? format('precipitation', s.rain.amount) : format('precipitation', 0, 0), sub: s.rain.amount > 0 ? t('topic.rainMost') : null }
      return s.rain
        ? {
            value: format('percent', s.rain.chance!),
            sub: s.rain.amount === null ? null : s.rain.amount > 0 ? t('topic.max', { value: format('precipitation', s.rain.amount) }) : format('precipitation', 0, 0),
          }
        : null
    case 'temperature': {
      const x = s.temperature
      if (!x) return null
      const deg = (k: number) => measure('temperature', k, 0).value
      return {
        value: deg(x.min) === deg(x.max) ? format('temperature', x.max, 0) : t('routeWeather.windRange', { min: deg(x.min), max: deg(x.max), unit: unitOf('temperature') }),
        sub: x.feelsMin === null ? null : t('topic.feelsLike', { value: format('temperature', x.feelsMin, 0) }),
      }
    }
    case 'tide': {
      const x = s.tide
      if (!x) return null
      // the day where it is not today (0.18.1, UX U3 / QA Q6: "HW 02:10" read as the past)
      const today = dayKey(now)
      // the second turn without the day where it is the first one's (2026-12-17, owner's wish: "then HW Fri 17:48"
      // wrapped to a third line and made every tile taller; now "→ HW 17:48" under "LW Fri 11:36")
      const first = x.departure ? dayKey(x.departure.ts) : today
      const when = (ts: string, sameAs = today) => (dayKey(ts) === today || dayKey(ts) === sameAs ? formatTime(ts) : formatWeekdayTime(ts))
      // a turn never breaks inside ('HW Thu' over '04:30')
      const turn = (k: 'high' | 'low', ts: string, sameAs?: string) => t(`topic.tide.${k}`, { time: when(ts, sameAs) }).replaceAll(' ', '\u00a0')
      if (!x.departure && !x.arrival) return { value: format('waveHeight', x.range), sub: t('topic.tide.none') }
      return {
        value: x.departure ? turn(x.departure.kind, x.departure.ts) : '—',
        sub: x.arrival ? t('topic.tide.arrival', { turn: turn(x.arrival.kind, x.arrival.ts, first) }) : null,
      }
    }
  }
}

/**
 * The passage at a glance (0.18, owner's decisions): a tile per topic (no alert marks since 2026-12-17), a tap
 * chooses the topic the charts, the table and the map show (the only control for it: the topic tabs were dropped
 * after the UX review, owner's decision). A topic without any value is greyed out, never left out, so nothing moves.
 */
export function TopicTiles({
  summary,
  topic,
  onTopic,
  enabled,
  label,
}: {
  summary: TopicSummary
  topic: Topic
  onTopic: (t: Topic) => void
  /** Whether a topic has any value (the page's rule, over every hour it shows). */
  enabled: (t: Topic) => boolean
  label: string
}) {
  return (
    <ul className="weather-tiles topic-tiles" aria-label={label}>
      {TOPICS.map((k) => {
        const text = tileText(k, summary)
        const cls = k === topic ? 'weather-tile topic-tile selected' : 'weather-tile topic-tile'
        return (
          <li key={k}>
            <button type="button" className={cls} data-topic={k} aria-pressed={k === topic} disabled={!enabled(k)} onClick={() => onTopic(k)}>
              <span className="topic-tile-name">{t(`topic.${k}`)}</span>
              <span className="weather-tile-value">{text ? text.value : '—'}</span>
              <span className={text || enabled(k) ? 'weather-tile-sub' : 'weather-tile-sub topic-tile-none'}>{text ? (text.sub ?? ' ') : enabled(k) ? '\u00a0' : t('topic.noData')}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
