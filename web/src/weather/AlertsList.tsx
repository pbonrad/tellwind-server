import type { RouteRatingWarning } from '../api/schema.gen.ts'
import { formatTime, formatWeekdayTime } from '../format/time.ts'
import { format } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { isSailingNote } from './topics.ts'

/**
 * Douglas calls 2.5–4 m a rough sea; below it (from 1.25 m, where the sea alert starts) the sea is moderate.
 * The level does not depend on the word (server weather/rating.ts, `SEA_BANDS_M`).
 */
const ROUGH_SEA_M = 2.5

/** What an alert says, in the user's units: "Moderate sea, waves up to 1.8 m". */
export function alertText(w: RouteRatingWarning): string {
  const peak = w.peak
  switch (w.kind) {
    case 'wind':
      return t('alert.wind', { value: format('windSpeed', peak, 0) })
    case 'sea':
      return t(peak !== null && peak >= ROUGH_SEA_M ? 'alert.seaRough' : 'alert.sea', { value: format('waveHeight', peak) })
    case 'windAgainstTide':
      return t('alert.windAgainstTide', { value: format('speed', peak) })
    case 'shortChop':
      return t(w.counts ? 'alert.shortChop' : 'alert.shortChopFollowing', { value: format('waveHeight', peak) })
    case 'gusts':
      return w.wind != null
        ? t('alert.gustsWind', { value: format('windSpeed', peak, 0), wind: format('windSpeed', w.wind, 0) })
        : t('alert.gusts', { value: format('windSpeed', peak, 0) })
    case 'thunder':
      return t('alert.thunder')
    case 'rain':
      return t('alert.rain', { value: format('precipitation', peak) })
    case 'visibility':
      return t('alert.visibility', { value: format('distance', peak) })
    case 'darkArrival':
      // in the twilight after sunset (light enough to come in) or past civil dusk, until sunrise (0.18.1, sailor S7)
      if (!w.peakAt) return t('alert.darkArrivalPolar')
      if (w.beforeSunrise && w.sunrise) return t('alert.sunriseArrival', { sunrise: formatTime(w.sunrise) })
      if (w.afterDusk === false) return t('alert.sunsetArrival', { sunset: formatTime(w.peakAt) })
      return w.sunrise ? t('alert.darkArrival', { sunrise: formatTime(w.sunrise) }) : t('alert.darkArrivalSunset', { sunset: formatTime(w.peakAt) })
    case 'upwind':
      // the wind on the course (2026-12-17, owner's wish: lean, the distance only; the wind chart shows the angle)
      return t('alert.upwind', { distance: format('distance', w.distance ?? null) })
    case 'strongCurrent':
      return t('alert.strongCurrent')
    case 'lightWind':
      // lean like the beat (owner's wish 2026-12-17): the distance only; the wind chart shows how little
      return t('alert.lightWind', { distance: format('distance', w.distance ?? null) })
  }
}

/** An alert by name, without its values and times: the dashboard's next passage (2026-12-29, owner: too much there); the route's page has the rest. */
export function alertBrief(w: RouteRatingWarning): string {
  switch (w.kind) {
    case 'windAgainstTide':
    case 'visibility':
    case 'darkArrival':
    case 'upwind':
    case 'lightWind':
      return t(`alert.brief.${w.kind}`)
    case 'shortChop':
      return t('alert.brief.shortChop')
    default:
      return alertText(w)
  }
}

/**
 * When, in one short time: the worst moment ("Wed 14:40"; owner's decision in 0.18.1: ranges and "2 times, worst at
 * …" took a line of their own; the chart shades how long it lasts). None for an arrival after dark: the passage
 * says when it arrives just above.
 */
export function alertWhen(w: RouteRatingWarning): string | null {
  if (w.kind === 'darkArrival') return null
  // to 10 minutes (0.18.1, sailor review S10): the points are about 12 minutes apart, so the minute jumped about
  // while the weather did not
  const at = Date.parse(w.peakAt ?? w.from)
  return formatWeekdayTime(new Date(Math.round(at / TEN_MINUTES) * TEN_MINUTES).toISOString())
}
const TEN_MINUTES = 600_000

/** Alerts of one kind over the passage, merged (0.18, owner's decision after the UX review). */
export interface MergedAlert extends RouteRatingWarning {
  /** How many separate runs were merged. */
  times: number
  /** The runs themselves, in time: each one's stretch is marked on the map (2026-12-17), not the gaps between. */
  runs: RouteRatingWarning[]
}

/**
 * Alerts the page already shows without them (2026-12-17, owner's decision): strong wind and the sea are the level's
 * own bands (the line's colour and "Set by"), gusts are in "Set by" and the wind tile, heavy rain in the rain tile. The
 * server still sends them (`alertText` keeps their words), so they could come back without a server release. Left:
 * what no tile or colour shows, wind against tide, short chop, thunder, poor visibility, the arrival and the notes.
 */
export const SHOWN_ELSEWHERE: ReadonlySet<RouteRatingWarning['kind']> = new Set(['wind', 'sea', 'gusts', 'rain'])

/** Kinds whose peak is the lowest value (visibility); the others the highest. */
const LOWEST: ReadonlySet<RouteRatingWarning['kind']> = new Set(['visibility', 'upwind', 'lightWind'])

/**
 * One alert per kind (owner's decision: a 3-day passage listed every run, 13 lines): from the first run's start to
 * the last one's end, the worst peak and its time; short chop from astern apart from the chop that counts. In the
 * server's order (by importance, 0.18.1), a kind where its first run stands.
 */
export function mergeAlerts(warnings: RouteRatingWarning[]): MergedAlert[] {
  const groups = new Map<string, MergedAlert>()
  for (const w of warnings) {
    const key = w.kind === 'shortChop' ? alertKey(w) : w.kind
    const m = groups.get(key)
    if (!m) {
      groups.set(key, { ...w, times: 1, runs: [w] })
      continue
    }
    m.times += 1
    m.runs.push(w)
    // the time and the distance along both span every run (0.18.1, QA review Q9: the distance was the worst run's)
    if (Date.parse(w.from) < Date.parse(m.from)) m.from = w.from
    if (Date.parse(w.to) > Date.parse(m.to)) m.to = w.to
    m.fromAlong = Math.min(m.fromAlong, w.fromAlong)
    m.toAlong = Math.max(m.toAlong, w.toAlong)
    m.counts ||= w.counts
    // a beat or a calm: the distances of every run (2026-12-17)
    if (w.distance !== undefined) m.distance = (m.distance ?? 0) + w.distance
    const worse = w.peak !== null && (m.peak === null || (LOWEST.has(w.kind) ? w.peak < m.peak : w.peak > m.peak))
    if (worse) {
      m.peak = w.peak
      m.peakAt = w.peakAt
      m.wind = w.wind
    }
  }
  return [...groups.values()]
}

/** An alert's row: short chop from astern apart from the chop that counts, as `mergeAlerts` keeps them. */
export const alertKey = (w: Pick<RouteRatingWarning, 'kind' | 'counts'>) => `${w.kind}-${w.counts}`

/** A number keeps its unit on a wrapped line ("2.2 / kn" read badly, 0.18.1). */
const keepUnits = (text: string) => text.replace(/(\d) (?=\S)/g, '$1\u00a0')

/** More rows than this, and the alerts that neither count nor are thunder fold into one line (0.18.1). */
const ALWAYS_SHOWN = 3

/**
 * Whether an alert is always shown: it sets or raises the level, or it is thunder (sailor review: never folded), or
 * a beat (2026-12-17: "can I sail it?" is the owner's first question, never folded away), or a current as strong as the
 * boat (0.37: it hardly gets on there).
 */
export const mustShow = (w: RouteRatingWarning) => w.counts || w.kind === 'thunder' || w.kind === 'strongCurrent' || w.kind === 'upwind'

/** An alert in a few words for the folded line: "visibility 0.5 nm", "chop from astern", "arrival after dark". */
export function alertShort(w: RouteRatingWarning): string {
  switch (w.kind) {
    case 'visibility':
      return t('alert.short.visibility', { value: format('distance', w.peak) })
    case 'darkArrival':
      if (w.beforeSunrise) return t('alert.short.sunriseArrival')
      return t(w.afterDusk === false ? 'alert.short.sunsetArrival' : 'alert.short.darkArrival')
    case 'shortChop':
      return t('alert.short.shortChop')
    case 'lightWind':
      return t('alert.short.lightWind', { distance: format('distance', w.distance ?? null) })
    default:
      return alertText(w)
  }
}

/**
 * The passage's alerts above the charts (release 0.18, owner's decisions after OhMyWind): a line per kind, by
 * importance (the server's order, 0.18.1), with the time of its worst moment beside the text (under it only where
 * both do not fit; 0.18.1);
 * a tap shows the worst moment on the charts and the map (`onPick`) and marks the line while that moment shows
 * (`picked`), and lights those the moment shown lies in (`at`: the route's line hovered or tapped on the map, the
 * charts, the table; 2026-12-18). Those that set or raise the level carry a square mark, the others a round one. Only what the level, the
 * tiles and the charts do not show (`SHOWN_ELSEWHERE`, 2026-12-17). With more than three, those that neither count nor
 * are thunder or a beat fold into one line that names them ("Also: visibility 0.5 nm, arrival after dark"), opening
 * to their rows (0.18.1, sailor's answer to the UX review). Says so when there are none; `quiet` (the dashboard): shows nothing then.
 */
export function AlertsList({
  quiet = false,
  warnings,
  picked,
  at,
  onPick,
  onMark,
}: {
  quiet?: boolean
  warnings: RouteRatingWarning[]
  picked: string | null
  /** The keys (`alertKey`) of the alerts the moment shown lies in. */
  at?: ReadonlySet<string>
  onPick: (w: MergedAlert, key: string) => void
  /** The runs of the alert under the pointer or the keyboard's focus (their stretches on the map), null when it leaves. */
  onMark?: (runs: RouteRatingWarning[] | null) => void
}) {
  const alerts = mergeAlerts(warnings.filter((w) => !SHOWN_ELSEWHERE.has(w.kind)))
  const fold = alerts.length > ALWAYS_SHOWN && alerts.some((w) => !mustShow(w))
  const shown = fold ? alerts.filter(mustShow) : alerts
  const folded = fold ? alerts.filter((w) => !mustShow(w)) : []
  const row = (w: MergedAlert) => {
    const key = alertKey(w)
    return (
      <li key={key}>
        <button
          type="button"
          className={['alert-row', w.counts && 'counts', isSailingNote(w.kind) && 'note', picked === key && 'picked', at?.has(key) && 'at'].filter(Boolean).join(' ')}
          aria-current={picked === key || undefined}
          onClick={() => onPick(w, key)}
          onMouseEnter={() => onMark?.(w.runs)}
          onMouseLeave={() => onMark?.(null)}
          onFocus={() => onMark?.(w.runs)}
          onBlur={() => onMark?.(null)}
        >
          <span className="alert-mark" aria-hidden="true" />
          <span className="alert-text">{keepUnits(alertText(w))}</span>
          {alertWhen(w) ? <span className="alert-when muted">{alertWhen(w)}</span> : null}
          {w.counts ? <span className="visually-hidden">, {t('alert.counts')}</span> : null}
        </button>
      </li>
    )
  }
  if (quiet && !alerts.length) return null
  const list = folded.map(alertShort).join(', ')
  return (
    <section className="alerts" aria-label={t('alert.title')}>
      <h3 className="section-label">{t('alert.title')}</h3>
      {alerts.length ? (
        <>
          {shown.length ? <ul className="alerts-list">{shown.map(row)}</ul> : null}
          {folded.length ? (
            // open while one of its alerts is picked, so the marked row stays in sight
            <details className="alerts-more" open={folded.some((w) => picked === alertKey(w)) || undefined}>
              {/* lit while closed and the moment lies in one of its alerts (opening it then would move the page) */}
              <summary className={folded.some((w) => at?.has(alertKey(w))) ? 'at' : undefined}>
                <span className="alert-mark" aria-hidden="true" />
                <span className="alerts-more-text">{shown.length ? t('alert.also', { list }) : list}</span>
              </summary>
              <ul className="alerts-list">{folded.map(row)}</ul>
            </details>
          ) : null}
        </>
      ) : (
        <p className="alerts-none muted">{t('alert.none')}</p>
      )}
    </section>
  )
}
