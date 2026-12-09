import { useState } from 'react'
import { BoatInfo } from '../components/BoatInfo.tsx'
import { usePageTitle } from '../app/title.ts'
import { boatName } from '../app/boats.ts'
import { Link, useOutletContext } from 'react-router'
import type { Boat, Dashboard, Status, Track, UserBoat, WeatherObservation } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { Tabs, type TabSpec } from '../components/Tabs.tsx'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { formatDateTime, formatRelative } from '../format/time.ts'
import { format, measure, type Quantity } from '../format/units.ts'
import type { BackState } from '../tracks/TrackPage.tsx'
import { i18n, t, type MessageKey } from '../i18n/index.ts'
import { useLiveDashboard, useNow, type LiveState } from '../live/useLiveDashboard.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { HistoryCharts } from './HistoryCharts.tsx'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { TrackDescription } from '../tracks/TrackDescription.tsx'
import { TrackEnds, TrackOverview } from '../tracks/TrackOverview.tsx'
import { WeatherList } from '../tracks/WeatherList.tsx'
import { batteries, batteryName, depthOf, firstValue, PATHS, value } from './values.ts'
import { WindDial } from './WindDial.tsx'

/**
 * The boat at a glance, updated live: status, map with the current or last track, weather,
 * the track's summary, the wind instrument with speed and heading, and every other value the
 * boat sends as a tile (tiles without a value are left out).
 */
export function DashboardPage() {
  const boat = useOutletContext<UserBoat>()
  usePageTitle(boatName(boat))
  const dashboard = useLiveDashboard(boat.id)
  const now = useNow()

  if (dashboard.isPending) return <Loading />
  if (showError(dashboard) || dashboard.data === undefined) return <ErrorMessage error={dashboard.error} onRetry={() => void dashboard.refetch()} />
  const d = dashboard.data
  const empty = !d.latest && !d.track

  return (
    <div className="dash">
      <DashHeader boat={boat} status={d.status} live={dashboard.live} now={now} />
      {empty ? (
        <section className="dash-empty card">
          <h2>{t('dash.noData.title')}</h2>
          <p className="muted">{t('dash.noData.text')}</p>
        </section>
      ) : (
        <>
          <DashMap d={d} />
          <div className="dash-panel">
            {/* always visible: how things are now, and the track */}
            <div className="dash-fixed">
              {d.status.state === 'offline' && d.latest ? (
                <p className="dash-note">
                  <Icon name="clock" size={16} />
                  {t('dash.valuesFrom', { time: formatDateTime(d.latest.ts) })}
                </p>
              ) : null}
              {d.track ? <CurrentTrack boatId={boat.id} track={d.track} state={d.status.state} /> : null}
            </div>
            <PanelTabs d={d} boatId={boat.id} now={now} />
          </div>
        </>
      )}
    </div>
  )
}

/** What the instruments read: also fed by the public share page and the replay. */
export type LiveValues = Pick<Dashboard, 'latest' | 'weather' | 'track'>

type PanelTab = 'instruments' | 'history' | 'weather'
const TAB_KEY = 'tellwind.dashboardTab'

function storedTab(): PanelTab {
  try {
    const v = localStorage.getItem(TAB_KEY)
    return v === 'history' || v === 'weather' ? v : 'instruments'
  } catch {
    return 'instruments'
  }
}

/** Instruments (dial + batteries), history charts and weather as tabs; the choice is remembered. */
function PanelTabs({ d, boatId, now }: { d: Dashboard; boatId: string; now: Date }) {
  const { engine } = useOutletContext<UserBoat>()
  const [tab, setTab] = useState<PanelTab>(storedTab)
  const select = (key: PanelTab) => {
    setTab(key)
    try {
      localStorage.setItem(TAB_KEY, key)
    } catch {
      // storage disabled: the choice lasts until the page is left
    }
  }
  const tabs: Array<TabSpec<PanelTab>> = [
    {
      key: 'instruments',
      label: t('tabs.instruments'),
      content: () => (
        <>
          <Instruments d={d} />
          <Batteries d={d} engine={engine} />
        </>
      ),
    },
    {
      key: 'history',
      label: t('tabs.history'),
      content: () => (
        <HistoryCharts
          boatId={boatId}
          track={d.track ? { id: d.track.id, start: d.track.start.ts, end: d.track.end.ts, underway: !d.track.ended } : null}
          newest={d.latest?.ts ?? null}
          now={now}
        />
      ),
    },
    {
      key: 'weather',
      label: t('tabs.weather'),
      content: () =>
        d.weather || d.trackWeather.length ? (
          <>
            {d.weather ? <WeatherCard weather={d.weather} now={now} /> : null}
            {d.trackWeather.length ? <WeatherList weather={[...d.trackWeather].reverse()} title={t('dash.weatherAlong')} /> : null}
          </>
        ) : (
          <p className="tab-empty muted">{t('weather.unavailable')}</p>
        ),
    },
  ]
  return <Tabs tabs={tabs} selected={tab} onSelect={select} label={t('tabs.label')} className="dash-tabs" />
}

export const STATUS_LABEL: Record<Status['state'], MessageKey> = {
  sailing: 'status.sailing',
  motoring: 'status.motoring',
  moored: 'status.moored',
  offline: 'status.offline',
}

function DashHeader({ boat, status, live, now }: { boat: UserBoat; status: Status; live: LiveState; now: Date }) {
  return (
    <header className="dash-header">
      <div className="dash-title">
        <div className="dash-boat">
          <h1>{boatName(boat)}</h1>
          <BoatInfo name={boatName(boat)} details={boat.details} />
        </div>
        <p className="dash-status">
          <span className={`status-pill status-${status.state}`}>
            <span className="status-dot" aria-hidden="true" />
            {t(STATUS_LABEL[status.state])}
          </span>
          <span className="muted">
            {status.lastSeenAt
              ? t('status.lastSeen', { when: formatRelative(status.lastSeenAt, i18n.language, now) })
              : t('status.neverSeen')}
          </span>
        </p>
      </div>
      {/* the live connection only shows when it's lost: then the values may be out of date */}
      <span role="status">
        {live === 'offline' ? (
          <span className="live-badge live-offline" title={t('live.offline.hint')}>
            <span className="live-dot" aria-hidden="true" />
            {t('live.offline')}
          </span>
        ) : null}
      </span>
    </header>
  )
}

function DashMap({ d }: { d: Dashboard }) {
  const track = d.track
  const position = d.latest?.position ?? null
  const direction = firstValue(d.latest ?? undefined, PATHS.headingTrue, PATHS.cog, PATHS.headingMagnetic)
  return (
    <div className="dash-map">
      <BoatMap
        key={d.boat.id} // another boat: a fresh map (shows all again)
        track={track?.geometry ?? null}
        start={track?.start.position ?? null}
        end={track?.ended ? track.end.position : null}
        startHome={track?.start.home ?? false}
        endHome={track?.end.home ?? false}
        boat={position ? { position, direction } : null}
        motoring={d.motoring}
        fitKey={track?.id ?? 'none'}
      />
    </div>
  )
}

/**
 * The current (or last) track: the label links to its page, then the same overview and start / end
 * as on the track page, and its description.
 */
function CurrentTrack({ boatId, track, state }: { boatId: string; track: Track; state: Status['state'] }) {
  const underway = !track.ended && (state === 'sailing' || state === 'motoring')
  const label = underway ? t('dash.currentTrack') : t('dash.lastTrack')
  return (
    <section className="current-track" aria-label={label}>
      <TrackOverview
        track={track}
        label={
          <Link
            className="section-label-link"
            to={`/boats/${encodeURIComponent(boatId)}/tracks/${encodeURIComponent(track.id)}`}
            // the track page's back link then leads back here
            state={{ back: { to: `/boats/${encodeURIComponent(boatId)}`, label: t('nav.dashboard') } } satisfies BackState}
          >
            {label}
            <Icon name="chevron" size={14} />
          </Link>
        }
      />
      <TrackEnds track={track} boatId={boatId} underway={underway} />
      <TrackDescription track={track} boatId={boatId} />
    </section>
  )
}

/**
 * A label as its usual short name (SOG, HDG, …); the full name as tooltip and for screen readers.
 */
function Short({ text, full }: { text: string; full: string }) {
  return (
    <span title={full}>
      <span aria-hidden="true">{text}</span>
      <span className="visually-hidden">{full}</span>
    </span>
  )
}

/** A value beside the dial: number, unit, short name. */
function Side({ corner, quantity, si, short, full }: { corner: string; quantity: Quantity; si: number | null; short: string; full: string }) {
  const m = measure(quantity, si)
  return (
    <div className={`instrument-side instrument-${corner}`}>
      <span className="side-value">
        {m.value}
        {m.value === '—' ? null : m.unit === '°' ? '°' : <small> {m.unit}</small>}
      </span>
      <span className="side-label">
        <Short text={short} full={full} />
      </span>
    </div>
  )
}

/**
 * The wind dial with a value in each corner, like the instruments on board: SOG and depth above,
 * true wind speed and heading below.
 */
export function Instruments({ d }: { d: LiveValues }) {
  const latest = d.latest ?? undefined
  const headingTrue = value(latest, PATHS.headingTrue)
  const heading = headingTrue ?? value(latest, PATHS.headingMagnetic)
  const hdgFull = heading !== null ? (headingTrue !== null ? t('dash.heading') : t('dash.headingMagnetic')) : t('dash.cog')
  const hdgShort = heading !== null ? t('dash.heading.short') : t('dash.cog.short')
  const depth = depthOf(latest)
  // true wind from the boat's instruments, else the weather report
  const tws = value(latest, PATHS.tws) ?? d.weather?.windSpeed ?? null
  return (
    <section className="instruments" aria-label={t('dash.instruments')}>
      <Side corner="tl" quantity="speed" si={value(latest, PATHS.sog)} short={t('dash.sog.short')} full={t('dash.sog')} />
      <WindDial angle={value(latest, PATHS.awa)} speed={value(latest, PATHS.aws)} />
      <Side
        corner="tr"
        quantity="depth"
        si={depth?.value ?? null}
        short={t('dash.depth.short')}
        full={depth ? t(`dash.depth.${depth.kind}`) : t('dash.depth')}
      />
      <Side corner="bl" quantity="windSpeed" si={tws} short={t('dash.tws.short')} full={t('dash.tws')} />
      <Side corner="br" quantity="bearing" si={heading ?? value(latest, PATHS.cog)} short={hdgShort} full={hdgFull} />
    </section>
  )
}

/** On the engine detection's battery: "Engine on" (above the threshold) or "Engine off". */
function EngineTag({ on, threshold }: { on: boolean; threshold: number }) {
  return (
    <span className={on ? 'battery-engine battery-engine-on' : 'battery-engine'} title={t('battery.engineHint', { voltage: format('voltage', threshold) })}>
      {t(on ? 'battery.engineOn' : 'battery.engineOff')}
    </span>
  )
}

/** Below 30 % the bar warns, below 15 % it is critical; both say "low" in words too. */
export const socLevel = (soc: number): 'ok' | 'low' | 'critical' => (soc < 0.15 ? 'critical' : soc < 0.3 ? 'low' : 'ok')

/**
 * One row per battery: state of charge (number and bar), voltage, current with its direction. The
 * battery used for engine detection says whether it shows the engine running (above the threshold).
 */
export function Batteries({ d, engine = null }: { d: LiveValues; engine?: UserBoat['engine'] }) {
  const list = batteries(d.latest ?? undefined)
  if (!list.length) return null
  return (
    <section className="batteries" aria-label={t('battery.title')}>
      <h2 className="section-label">{t('battery.title')}</h2>
      <ul>
        {list.map((b) => {
          const name = batteryName(b.id)
          const level = b.soc === null ? null : socLevel(b.soc)
          const flow =
            b.current === null || Math.abs(b.current) < 0.1
              ? null
              : b.current > 0
                ? t('battery.charging')
                : t('battery.discharging')
          return (
            <li key={b.id} className="battery">
              <div className="battery-head">
                <span className="battery-icon">
                  <Icon name="battery" size={20} />
                </span>
                <span className="battery-name">{name}</span>
                {engine && engine.battery === b.id && b.voltage !== null ? <EngineTag on={b.voltage > engine.threshold} threshold={engine.threshold} /> : null}
                {b.soc !== null ? (
                  <span className={`battery-soc battery-${level}`}>
                    {format('percent', b.soc)}
                    {level !== 'ok' ? <span className="battery-flag">{t(level === 'critical' ? 'battery.critical' : 'battery.low')}</span> : null}
                  </span>
                ) : null}
              </div>
              {b.soc !== null ? (
                <div
                  className={`battery-bar battery-${level}`}
                  role="meter"
                  aria-label={t('battery.soc', { name })}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(b.soc * 100)}
                >
                  <span style={{ inlineSize: `${Math.max(0, Math.min(1, b.soc)) * 100}%` }} />
                </div>
              ) : null}
              <p className="battery-values">
                {b.voltage !== null ? <span>{format('voltage', b.voltage)}</span> : null}
                {b.current !== null ? (
                  <span className="battery-current">
                    {format('current', Math.abs(b.current))}
                    {flow ? <span className="muted"> {flow}</span> : null}
                  </span>
                ) : null}
              </p>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function WeatherCard({ weather, now }: { weather: WeatherObservation; now: Date }) {
  const rows: Array<[MessageKey, string]> = [
    ['weather.feelsLike', format('temperature', weather.feelsLike)],
    [
      'weather.wind',
      weather.windSpeed === null
        ? '—'
        : `${format('windSpeed', weather.windSpeed)}${weather.windDirection !== null ? ` ${t('weather.from')} ${format('bearing', weather.windDirection)}` : ''}`,
    ],
    ['weather.gusts', format('windSpeed', weather.windGust)],
    ['weather.pressure', format('pressure', weather.pressure)],
    ['weather.humidity', format('percent', weather.humidity)],
    ['weather.clouds', format('percent', weather.clouds)],
    ['weather.visibility', weather.visibility === null ? '—' : format('distance', weather.visibility)],
    ['weather.rain', format('precipitation', weather.rain1h)],
  ]
  return (
    <section className="weather card-flat" aria-label={t('weather.title')}>
      <p className="weather-headline">
        <WeatherIcon icon={weather.icon} conditionId={weather.conditionId} size={44} />
        <span className="weather-temp">{format('temperature', weather.temperature)}</span>
        {weather.description ? <span className="weather-desc">{weather.description}</span> : null}
      </p>
      <dl className="weather-list">
        {rows
          .filter(([, v]) => v !== '—')
          .map(([k, v]) => (
            <div key={k}>
              <dt>{t(k)}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      <p className="weather-source muted">
        {t(weather.simulated ? 'weather.sourceSimulated' : 'weather.source', {
          when: formatRelative(weather.observedAt, i18n.language, now),
        })}
      </p>
    </section>
  )
}
