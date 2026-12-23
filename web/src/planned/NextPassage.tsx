import { useState } from 'react'
import { Link } from 'react-router'
import type { Destination, UserBoat } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { dayKey, formatTime, formatWeekdayTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { DEFAULT_PLANNING_SPEED } from '../settings/PlanningCard.tsx'
import type { BackState } from '../tracks/TrackPage.tsx'
import { alertText, alertWhen, mergeAlerts, SHOWN_ELSEWHERE } from '../weather/AlertsList.tsx'
import { LevelBadge, LevelButton, SailIndexBadge } from '../weather/WeatherOverview.tsx'
import { storedFilters } from './BestDepartures.tsx'
import { useRouteDepartures, useRouteWeather } from './queries.ts'

/** Alerts the card shows at most: the rest is on the route page. */
const MAX_ALERTS = 2
/** Within this (m) of the route's start the passage is the whole route, as on the route page (a berth lies off its line). */
const AT_START = 1852

/** The passage from where the boat lies, at its planning speed; one that stopped on the way sets out from there. */
function passageOf(boat: UserBoat, d: Destination) {
  return { reverse: d.reverse, speed: boat.planningSpeed ?? DEFAULT_PLANNING_SPEED, from: d.along !== null && d.along > AT_START ? d.along : 0 }
}

const useLeavingNow = (boat: UserBoat, d: Destination) => useRouteWeather(boat.id, d.routeId, { ...passageOf(boat, d), depart: null })

/** The level of leaving now in the Next destination box, on every tab (0.28); nothing until it is known. */
export function LeavingNowLevel({ boat, destination, onShow }: { boat: UserBoat; destination: Destination; onShow: () => void }) {
  const { data, isPlaceholderData } = useLeavingNow(boat, destination)
  return data && !isPlaceholderData ? <LevelButton level={data.rating.level} what={t('nextPassage.now')} onShow={onShow} /> : null
}

/**
 * The next passage while moored (0.28, owner's decision 2026-12-19: a compact card, not the route's whole weather; first
 * in the Passage tab since 2026-12-23): how demanding leaving now is with its main alerts, the best window (with the
 * route's own daylight filters) and the way to the route page to plan it. For planning, not for navigation.
 */
export function NextPassage({ boat, destination: d }: { boat: UserBoat; destination: Destination }) {
  const [filters] = useState(() => storedFilters(boat.id, d.routeId))
  const weather = useLeavingNow(boat, d)
  const departures = useRouteDepartures(boat.id, d.routeId, { ...passageOf(boat, d), daylight: filters.arrive, departDaylight: filters.depart })
  const now = weather.data
  const alerts = now ? mergeAlerts(now.rating.warnings.filter((w) => !SHOWN_ELSEWHERE.has(w.kind))).slice(0, MAX_ALERTS) : []
  const window = departures.data?.best[0]
  const best = window && departures.data?.departures.find((x) => x.depart === window.best)
  const dashboard = `/boats/${encodeURIComponent(boat.id)}`
  return (
    <section className="next-passage" aria-label={t('nextPassage.title')}>
      <div className="next-passage-head">
        <h2 className="section-label">{t('nextPassage.title')}</h2>
        <Link
          className="next-passage-plan"
          to={`${dashboard}/routes/${encodeURIComponent(d.routeId)}${d.reverse ? '?reverse=1' : ''}`}
          state={{ back: { to: dashboard, label: t('nav.dashboard') } } satisfies BackState}
        >
          {t('nextPassage.plan')}
          <Icon name="chevron" size={14} />
        </Link>
      </div>
      {now ? (
        <dl className="next-passage-facts">
          <dt>{t('nextPassage.now')}</dt>
          <dd>
            <span className="next-passage-rating">
              <LevelBadge level={now.rating.level} />
              {now.sailIndex ? <SailIndexBadge value={now.sailIndex} /> : null}
            </span>
            {alerts.map((a) => (
              <span key={`${a.kind}-${a.counts}`} className="next-passage-note muted">
                {[alertText(a), alertWhen(a)].filter(Boolean).join(' · ')}
              </span>
            ))}
          </dd>
          {departures.data ? (
            <>
              <dt>{t('nextPassage.best')}</dt>
              <dd>
                {window && best ? (
                  <>
                    <span className="next-passage-rating">
                      <strong>{windowText(window)}</strong>
                      <LevelBadge level={best.level} />
                      <SailIndexBadge value={best} />
                    </span>
                    <span className="next-passage-note muted">{t('departures.arrives', { when: formatWeekdayTime(best.arrive) })}</span>
                  </>
                ) : (
                  <span className="muted">{t('nextPassage.noBest')}</span>
                )}
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        <p className="muted" role="status">
          {t(weather.isError ? 'nextPassage.unavailable' : 'nextPassage.loading')}
        </p>
      )}
    </section>
  )
}

/** "Sat 06:00–09:00", the end with its weekday where it is another day. */
function windowText(w: { from: string; to: string }): string {
  if (w.from === w.to) return formatWeekdayTime(w.from)
  return t('departures.window', { from: formatWeekdayTime(w.from), to: dayKey(w.to) === dayKey(w.from) ? formatTime(w.to) : formatWeekdayTime(w.to) })
}
