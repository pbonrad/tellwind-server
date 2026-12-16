import { useId, useState } from 'react'
import type { RouteRating } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { formatTime, formatWeekdayTime } from '../format/time.ts'
import { format, measure, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { TOPICS, type Topic, type TopicSummary } from './topics.ts'

/**
 * How demanding the passage is (release 0.18, owner's decisions): "Level 3 · Sustained" in the level's colour
 * (calm to red, the route line's too) at the top of the overview; where the forecast ends before the arrival,
 * until when it is rated. An info button shows what the level means (phones have no hover, UX review). Nothing
 * without a forecast.
 */
export function RatingBadge({ rating }: { rating: RouteRating }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  if (rating.level === null) return null
  return (
    <div className="rating">
      <div className="rating-row">
        <p className="rating-badge" data-level={rating.level}>
          <span className="rating-dot" aria-hidden="true" />
          <strong>{t('rating.level', { level: rating.level })}</strong>
          <span>{t(`rating.label.${rating.level}` as 'rating.label.1')}</span>
          {rating.coveredUntil ? <span className="rating-covered muted">{t('rating.coveredUntil', { when: formatWeekdayTime(rating.coveredUntil) })}</span> : null}
        </p>
        <button
          type="button"
          className="icon-button rating-info"
          aria-expanded={open}
          aria-controls={id}
          aria-label={t('rating.explain')}
          title={t('rating.explain')}
          onClick={() => setOpen((o) => !o)}
        >
          <Icon name="info" size={18} />
        </button>
      </div>
      <p id={id} className="rating-hint muted" hidden={!open}>
        {t('rating.hint')}
      </p>
    </div>
  )
}

/** A tile's value and the small line under it, in the user's units. */
export function tileText(topic: Topic, s: TopicSummary): { value: string; sub: string | null } | null {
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
      return s.current ? { value: format('speed', s.current.max), sub: null } : null
    case 'rain':
      // the most in an hour always, also none (owner's wish: a chance with no amount read as a missing one)
      return s.rain
        ? {
            value: format('percent', s.rain.chance),
            sub: s.rain.amount === null ? null : s.rain.amount > 0 ? t('topic.rainUpTo', { value: format('precipitation', s.rain.amount) }) : format('precipitation', 0, 0),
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
      const turn = (k: 'high' | 'low', ts: string) => t(`topic.tide.${k}`, { time: formatTime(ts) })
      if (!x.departure && !x.arrival) return { value: format('waveHeight', x.range), sub: t('topic.tide.none') }
      return {
        value: x.departure ? turn(x.departure.kind, x.departure.ts) : '—',
        sub: x.arrival ? t('topic.tide.arrival', { turn: turn(x.arrival.kind, x.arrival.ts) }) : null,
      }
    }
  }
}

/**
 * The passage at a glance (0.18, owner's decisions): a tile per topic, the topic's alert marks its tile, a tap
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
        const alert = summary.alerts.includes(k)
        const cls = ['weather-tile', 'topic-tile', alert ? 'weather-tile-warned' : '', k === topic ? 'selected' : ''].filter(Boolean).join(' ')
        return (
          <li key={k}>
            <button type="button" className={cls} aria-pressed={k === topic} disabled={!enabled(k)} onClick={() => onTopic(k)}>
              <span className="topic-tile-name">{t(`topic.${k}`)}</span>
              <span className="weather-tile-value">{text ? text.value : '—'}</span>
              <span className="weather-tile-sub">{text ? (text.sub ?? ' ') : enabled(k) ? '\u00a0' : t('topic.noData')}</span>
              {alert ? <span className="visually-hidden">, {t('topic.alert')}</span> : null}
            </button>
          </li>
        )
      })}
    </ul>
  )
}
