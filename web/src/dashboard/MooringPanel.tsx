import { WeatherUnavailable } from '../components/WeatherUnavailable.tsx'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { Mooring, WeatherNow, WeatherObservation } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { formatDateTime, formatRelative } from '../format/time.ts'
import { i18n, t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'
import { FlaggedName } from '../stats/flags.tsx'
import type { BackState } from '../tracks/TrackPage.tsx'
import { WeatherCard, WeatherMore, WeatherSourceLine } from './DashboardPage.tsx'
import { Forecast } from './Forecast.tsx'
import { useMooredMark, useWeatherNow, type WeatherSource } from './mooring.ts'

/** The weather now in the shape of a stored observation, so the usual card shows it. */
const asObservation = (w: WeatherNow): WeatherObservation => ({
  ...w.current,
  recordTs: w.current.observedAt,
  position: w.position,
  source: w.source,
  kind: 'live',
  simulated: w.simulated,
})

/**
 * Mooring mode (release 0.12): while the boat lies still, online or offline, the panel shows where
 * it is and since when instead of a track. Since 0.17 the weather and the instruments are tabs below it, as
 * under way (owner's decision: dashboard and share pages alike). On the dashboard (`boatId`) a mark set by hand
 * can be taken back.
 */
export function MooringPanel({
  mooring,
  boatId,
  trackHref,
  back,
  now,
  next,
}: {
  mooring: Mooring
  /** The owner's / crew's dashboard: "Under way again" for a mark set by hand. */
  boatId?: string
  /** The last track's page, when the viewer may open it. */
  trackHref?: string | null
  /** Where the track page's back link leads. */
  back?: BackState['back']
  now: Date
  /** The owner's / crew's dashboard: the next destination (never on share pages, owner's decision). */
  next?: ReactNode
}) {
  const end = { ts: mooring.arrivedAt ?? mooring.position.ts, position: mooring.position, place: mooring.place, home: mooring.home, placeEdited: false }
  return (
    <section className="mooring" aria-labelledby="mooring-title">
      {/* on the dashboard the status right above says "Moored": no second line for it (2026-12-23, room for the tabs) */}
      <h2 id="mooring-title" className={boatId === undefined ? 'section-label' : 'visually-hidden'}>
        {t('mooring.title')}
      </h2>
      <p className="mooring-place">
        <PinIcon kind="end" home={mooring.home} size={20} />
        <FlaggedName end={end} />
      </p>
      {mooring.arrivedAt || trackHref ? (
        <p className="mooring-since muted">
          {mooring.arrivedAt ? <span>{t('mooring.arrived', { time: formatDateTime(mooring.arrivedAt), ago: formatRelative(mooring.arrivedAt, i18n.language, now) })}</span> : null}
          {trackHref ? (
            <Link className="mooring-track" to={trackHref} state={back ? ({ back } satisfies BackState) : undefined}>
              {t('dash.lastTrack')}
              <Icon name="chevron" size={13} />
            </Link>
          ) : null}
        </p>
      ) : null}
      {mooring.marked && boatId !== undefined ? <UnderwayAgain boatId={boatId} /> : null}
      {next}
    </section>
  )
}

/**
 * The weather at the boat's position now, the chance of rain, sunrise and sunset, then the forecast
 * (mooring mode; under way too since 0.13). `fallback`: the newest stored observation, shown when the
 * weather service does not answer.
 */
export function WeatherNowCard({
  source,
  position,
  now,
  fallback,
}: {
  source: WeatherSource
  position: { latitude: number; longitude: number }
  now: Date
  fallback?: WeatherObservation | null
}) {
  const weather = useWeatherNow(source, position)
  if (weather.isPending) {
    return (
      <p className="tab-empty muted" role="status">
        {t('mooring.weatherLoading')}
      </p>
    )
  }
  if (!weather.data) {
    return fallback ? (
      <WeatherCard weather={fallback} now={now} />
    ) : (
      <WeatherUnavailable error={weather.error} onRetry={() => void weather.refetch()} retrying={weather.isFetching} />
    )
  }
  return (
    <div className="mooring-weather">
      <WeatherCard
        weather={asObservation(weather.data)}
        heading={t('weather.now')}
        restBelow
        now={now}
        sun={weather.data.sun}
        rainChance={weather.data.forecast[0]?.precipitation ?? null}
      />
      <Forecast steps={weather.data.forecast} earlier={weather.data.earlier} current={weather.data.current} now={now} marked={weather.data.warnings?.map((w) => w.peakAt)} />
      <WeatherMore
        weather={asObservation(weather.data)}
        now={now}
        pressureTrend={weather.data.pressureTrend}
        rainChance={weather.data.forecast[0]?.precipitation ?? null}
        tide={weather.data.tide}
      />
      <WeatherSourceLine weather={asObservation(weather.data)} now={now} atPoint={'at' in source && source.at !== undefined} />
    </div>
  )
}

/** A mark set by hand: say so, and let it be taken back ("Under way again"). */
function UnderwayAgain({ boatId }: { boatId: string }) {
  const { clear } = useMooredMark(boatId)
  return (
    <p className="mooring-marked">
      <span className="muted">{t('mooring.marked')}</span>
      <button type="button" className="button-quiet button-small" disabled={clear.isPending} onClick={() => clear.mutate()}>
        {t('mooring.underwayAgain')}
      </button>
      {clear.isError ? (
        <span className="form-error" role="alert">
          {errorText(clear.error)}
        </span>
      ) : null}
    </p>
  )
}

/**
 * "Mark as moored" (owner and crew) while the boat counts as under way: for when detection missed
 * the stop, e.g. the boat went offline on arrival. Confirmed in a dialog that says what happens.
 */
export function MarkMoored({ boatId }: { boatId: string }) {
  const [confirming, setConfirming] = useState(false)
  const { mark } = useMooredMark(boatId)
  const close = () => {
    setConfirming(false)
    mark.reset()
  }
  return (
    <>
      {/* on the status line; where it is narrow only the anchor shows (the words stay its name and tooltip) */}
      <button type="button" className="button-quiet button-small mark-moored" title={t('mooring.mark')} onClick={() => setConfirming(true)}>
        <Icon name="anchor" size={15} />
        <span className="mark-moored-label">{t('mooring.mark')}</span>
      </button>
      {confirming ? (
        <Dialog
          title={t('mooring.markTitle')}
          onClose={close}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={close}>
                {t('common.cancel')}
              </button>
              <button type="button" className="button-primary" disabled={mark.isPending} onClick={() => mark.mutate(undefined, { onSuccess: close })}>
                {t('mooring.markConfirm')}
              </button>
            </>
          }
        >
          <p>{t('mooring.markText')}</p>
          {mark.isError ? (
            <p className="form-error" role="alert">
              {errorText(mark.error)}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </>
  )
}
