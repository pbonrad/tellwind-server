import { useState, type ReactNode } from 'react'
import { BoatInfo } from '../components/BoatInfo.tsx'
import { usePageTitle } from '../app/title.ts'
import { boatName } from '../app/boats.ts'
import { Link, useOutletContext } from 'react-router'
import type { Boat, Dashboard, Status, Track, UserBoat, WeatherObservation } from '../api/schema.gen.ts'
import { Icon, type IconName } from '../components/Icon.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { Tabs, type TabSpec } from '../components/Tabs.tsx'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { formatDateTime, formatRelative, formatTime } from '../format/time.ts'
import { format, formatDistance, formatDuration, formatSpeed, measure, type Quantity } from '../format/units.ts'
import type { BackState } from '../tracks/TrackPage.tsx'
import { i18n, t, type MessageKey } from '../i18n/index.ts'
import { useLiveDashboard, useNow, type LiveState } from '../live/useLiveDashboard.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { HistoryCharts } from './HistoryCharts.tsx'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { FlaggedName } from '../stats/flags.tsx'
import { TrackDescription } from '../tracks/TrackDescription.tsx'
import { batteries, batteryName, depthOf, firstValue, PATHS, peak, value } from './values.ts'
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
              <ConditionsRow d={d} />
              {d.track ? <TrackSummary boatId={boat.id} track={d.track} state={d.status.state} /> : null}
            </div>
            <PanelTabs d={d} boatId={boat.id} now={now} />
          </div>
        </>
      )}
    </div>
  )
}

/** What the instruments, tiles and conditions row read: also fed by the public share page. */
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

/** Instruments (dial + tiles), history charts and weather as tabs; the choice is remembered. */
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
          <Tiles d={d} />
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
      content: () => (d.weather ? <WeatherCard weather={d.weather} now={now} /> : <p className="tab-empty muted">{t('weather.unavailable')}</p>),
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
        fitKey={track?.id ?? 'none'}
      />
    </div>
  )
}

/** The big row under the map: air temperature, true wind, depth. */
export function ConditionsRow({ d }: { d: LiveValues }) {
  const latest = d.latest ?? undefined
  // true wind from the boat's instruments, else the weather report
  const fromBoat = value(latest, PATHS.tws) !== null
  const tws = fromBoat ? value(latest, PATHS.tws) : (d.weather?.windSpeed ?? null)
  const twd = value(latest, PATHS.twd) ?? d.weather?.windDirection ?? null
  const depth = depthOf(latest)
  // air temperature only comes with the weather report (OpenWeatherMap key)
  const air = d.weather?.temperature ?? null
  return (
    <section className={`conditions conditions-${air !== null ? 3 : 2}`} aria-label={t('dash.conditions')}>
      {air !== null ? (
        <Big
          icon="thermometer"
          visual={
            d.weather?.icon || d.weather?.conditionId ? (
              <WeatherIcon
                icon={d.weather.icon}
                conditionId={d.weather.conditionId}
                size={26}
                label={d.weather.description ?? d.weather.condition ?? t('weather.title')}
              />
            ) : undefined
          }
          label={t('dash.air')}
          quantity="temperature"
          si={air}
        />
      ) : null}
      <Big
        icon="wind"
        label={t('dash.trueWind')}
        quantity="windSpeed"
        si={tws}
        extra={twd !== null ? <WindArrow direction={twd} /> : null}
      />
      <Big
        icon="depth"
        label={depth ? <Short text={t('dash.depth')} full={t(`dash.depth.${depth.kind}`)} /> : t('dash.depth')}
        quantity="depth"
        si={depth?.value ?? null}
      />
    </section>
  )
}

function Big({
  icon,
  visual,
  label,
  quantity,
  si,
  digits,
  extra,
}: {
  icon: IconName
  /** Shown instead of the icon, e.g. the weather symbol. */
  visual?: ReactNode
  label: ReactNode
  quantity: Quantity
  si: number | null
  digits?: number
  extra?: ReactNode
}) {
  const m = measure(quantity, si, digits)
  return (
    <div className="big">
      <span className="big-icon">{visual ?? <Icon name={icon} size={22} />}</span>
      <span className="big-text">
        <span className="big-value">
          {m.value}
          {m.value !== '—' ? <small>{m.unit === '°' || m.unit === '°C' ? m.unit : ` ${m.unit}`}</small> : null}
        </span>
        {/* extras (the wind arrow) go next to the label: the value line stays narrow */}
        <span className="big-label">
          {label}
          {extra}
        </span>
      </span>
    </div>
  )
}

/** Arrow pointing where the wind blows to; `direction` = where it comes from (rad, true). */
function WindArrow({ direction }: { direction: number }) {
  const deg = (direction * 180) / Math.PI + 180
  return (
    <svg className="wind-arrow" viewBox="-10 -10 20 20" width="14" height="14" role="img" aria-label={t('dash.windFrom', { dir: format('bearing', direction) })}>
      <g transform={`rotate(${deg.toFixed(0)})`}>
        <path d="M0 -8 L5 3 L0 0.5 L-5 3 Z" />
      </g>
    </svg>
  )
}

function TrackSummary({ boatId, track, state }: { boatId: string; track: Track; state: Status['state'] }) {
  const underway = !track.ended && (state === 'sailing' || state === 'motoring')
  return (
    <section className="track-summary" aria-label={underway ? t('dash.currentTrack') : t('dash.lastTrack')}>
      <div className="section-head">
        <h2 className="section-label">{underway ? t('dash.currentTrack') : t('dash.lastTrack')}</h2>
        <Link
          className="section-link"
          to={`/boats/${encodeURIComponent(boatId)}/tracks/${encodeURIComponent(track.id)}`}
          // the track page's back link then leads back here
          state={{ back: { to: `/boats/${encodeURIComponent(boatId)}`, label: t('nav.dashboard') } } satisfies BackState}
        >
          {t('dash.trackDetails')}
          <Icon name="chevron" size={14} />
        </Link>
      </div>
      <div className="track-stats">
        <Stat label={t('dash.duration')} text={formatDuration(track.durationSeconds)} />
        <Stat label={t('dash.distance')} text={formatDistance(track.distance)} />
        <Stat label={t('dash.avgSpeed')} text={formatSpeed(track.avgSpeed)} />
      </div>
      <ol className="track-ends">
        <li>
          <PinIcon kind="start" home={track.start.home} />
          <span className="end-name"><FlaggedName end={track.start} /></span>
          <span className="end-time muted">{formatDateTime(track.start.ts)}</span>
        </li>
        <li>
          <PinIcon kind={underway ? 'boat' : 'end'} home={!underway && track.end.home} />
          <span className="end-name">{underway ? t('dash.underway') : <FlaggedName end={track.end} />}</span>
          <span className="end-time muted">{underway ? formatTime(track.end.ts) : formatDateTime(track.end.ts)}</span>
        </li>
      </ol>
      <TrackDescription track={track} boatId={boatId} />
    </section>
  )
}

function Stat({ label, text }: { label: string; text: string }) {
  return (
    <div className="stat">
      <span className="stat-value">{text}</span>
      <span className="stat-label">{label}</span>
    </div>
  )
}

/** Speed – wind dial – heading, like a row of instruments on board. */
/**
 * A label as its usual short name (STW, COG, …); the full name as tooltip and for screen readers.
 */
function Short({ text, full }: { text: string; full: string }) {
  return (
    <span title={full}>
      <span aria-hidden="true">{text}</span>
      <span className="visually-hidden">{full}</span>
    </span>
  )
}

export function Instruments({ d }: { d: LiveValues }) {
  const latest = d.latest ?? undefined
  const sog = measure('speed', value(latest, PATHS.sog))
  const headingTrue = value(latest, PATHS.headingTrue)
  const heading = headingTrue ?? value(latest, PATHS.headingMagnetic)
  const cog = value(latest, PATHS.cog)
  const hdg = heading !== null ? measure('bearing', heading) : measure('bearing', cog)
  const hdgLabel = heading !== null ? (headingTrue !== null ? t('dash.heading') : t('dash.headingMagnetic')) : t('dash.cog')
  const hdgShort = heading !== null ? t('dash.heading.short') : t('dash.cog.short')
  return (
    <section className="instruments" aria-label={t('dash.instruments')}>
      <div className="instrument-side">
        <span className="side-value">{sog.value}</span>
        <span className="side-label">
          <Short text={t('dash.sog.short')} full={t('dash.sog')} /> <small>{sog.unit}</small>
        </span>
      </div>
      <WindDial angle={value(latest, PATHS.awa)} speed={value(latest, PATHS.aws)} />
      <div className="instrument-side">
        <span className="side-value">
          {hdg.value}
          {hdg.value !== '—' ? '°' : ''}
        </span>
        <span className="side-label">
          <Short text={hdgShort} full={hdgLabel} />
        </span>
      </div>
    </section>
  )
}

interface TileSpec {
  key: string
  icon: IconName
  label: MessageKey
  quantity: Quantity
  si: number | null
  digits?: number
}

export function Tiles({ d }: { d: LiveValues }) {
  const latest = d.latest ?? undefined
  const roll = value(latest, PATHS.roll)
  // gusts: the highest true wind in the last interval
  const gust = peak(latest, PATHS.tws)
  const tiles: TileSpec[] = [
    { key: 'stw', icon: 'speed', label: 'tile.stw', quantity: 'speed', si: value(latest, PATHS.stw) },
    { key: 'cog', icon: 'compass', label: 'tile.cog', quantity: 'bearing', si: value(latest, PATHS.cog) },
    { key: 'avg', icon: 'speed', label: 'tile.avgSog', quantity: 'speed', si: d.track?.avgSpeed ?? null },
    { key: 'gust', icon: 'wind', label: 'tile.gusts', quantity: 'windSpeed', si: gust },
    { key: 'twa', icon: 'wind', label: 'tile.twa', quantity: 'angle', si: value(latest, PATHS.twa) },
    { key: 'heel', icon: 'heel', label: 'tile.heel', quantity: 'angle', si: roll === null ? null : Math.abs(roll) },
  ] // always the same tiles, sailing or moored: "—" where there is no value
  return (
    <section className="tiles" aria-label={t('dash.values')}>
      {tiles.map((tile) => {
        const m = measure(tile.quantity, tile.si, tile.digits)
        return (
          <div className="tile" key={tile.key}>
            <span className="tile-icon">
              <Icon name={tile.icon} size={20} />
            </span>
            <span className="tile-text">
              <span className="tile-value">
                {m.value}
                <small>{m.unit === '°' ? m.unit : ` ${m.unit}`}</small>
              </span>
              <span className="tile-label">
                <Short text={t(`${tile.label}.short` as MessageKey)} full={t(tile.label)} />
              </span>
            </span>
          </div>
        )
      })}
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
