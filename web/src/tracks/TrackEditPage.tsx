import { useId, useMemo, useState } from 'react'
import { Link, useNavigate, useOutletContext, useParams } from 'react-router'
import { isApiError } from '../api/client.ts'
import type { Boat, LineString, TrackDetail } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { usePageTitle } from '../app/title.ts'
import { Icon } from '../components/Icon.tsx'
import { Tabs } from '../components/Tabs.tsx'
import { trackRoute } from '../dashboard/values.ts'
import { formatDate, formatTime } from '../format/time.ts'
import { formatDistance, formatDuration } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, errorText, Loading, showError } from '../pages/misc.tsx'
import { prepareReplay, type Fix } from '../replay/replay.ts'
import { useSplitTrack, useTrack, useTrackRecords, useTrimTrack } from './queries.ts'

type Mode = 'trim' | 'split'

/**
 * `/boats/:boatId/tracks/:trackId/edit`: trim a track (a new start and/or end, e.g. after the
 * phone kept tracking ashore; the parts cut off are hidden) or split it in two. Sliders move over
 * the track's positions; the map shows the result before it is saved.
 */
export function TrackEditPage() {
  const boat = useOutletContext<Boat>()
  const { trackId = '' } = useParams()
  const track = useTrack(boat.id, trackId)
  const records = useTrackRecords(boat.id, trackId)
  usePageTitle(t('edit.title'), track.data ? trackRoute(track.data) : t('nav.tracks'), boatName(boat))
  const fixes = useMemo(
    () => (track.data && records.data ? prepareReplay(track.data, records.data.filter((r) => r !== null)).fixes : undefined),
    [track.data, records.data],
  )
  if (track.isPending || records.isPending) return <Loading />
  if (showError(track) || !track.data) return <ErrorMessage error={track.error} onRetry={() => void track.refetch()} />
  if (showError(records) || !fixes) return <ErrorMessage error={records.error} onRetry={() => void records.refetch()} />
  return <Editor boatId={boat.id} track={track.data} fixes={fixes} />
}

const line = (fixes: Fix[]): LineString => ({ type: 'LineString', coordinates: fixes.map((f) => [f.lon, f.lat]) })
const pos = (f: Fix) => ({ latitude: f.lat, longitude: f.lon })
/** "14:05", with the date when it is not the track's first day. */
const when = (ms: number, firstDay: string) => {
  const day = formatDate(new Date(ms).toISOString())
  return day === firstDay ? formatTime(new Date(ms)) : `${day}, ${formatTime(new Date(ms))}`
}

function Editor({ boatId, track, fixes }: { boatId: string; track: TrackDetail; fixes: Fix[] }) {
  const navigate = useNavigate()
  const [mode, setMode] = useState<Mode>('trim')
  const last = fixes.length - 1
  const [from, setFrom] = useState(0)
  const [to, setTo] = useState(last)
  const [cut, setCut] = useState(Math.max(1, Math.floor(last / 2)))
  const trim = useTrimTrack(boatId, track.id)
  const split = useSplitTrack(boatId, track.id)
  const firstDay = formatDate(track.start.ts)
  const trackUrl = `/boats/${encodeURIComponent(boatId)}/tracks/${encodeURIComponent(track.id)}`

  // only finished tracks (owner's decision); the server answers 409 as well
  if (!track.ended) {
    return (
      <EditShell track={track} trackUrl={trackUrl}>
        <p className="dash-note">{t('edit.underWay')}</p>
      </EditShell>
    )
  }
  if (fixes.length < 4) {
    return (
      <EditShell track={track} trackUrl={trackUrl}>
        <p className="dash-note">{t('edit.tooShort')}</p>
      </EditShell>
    )
  }

  const span = (a: number, b: number) => ({
    from: when(fixes[a]!.ms, firstDay),
    to: when(fixes[b]!.ms, firstDay),
    distance: formatDistance(fixes[b]!.run - fixes[a]!.run),
    duration: formatDuration((fixes[b]!.ms - fixes[a]!.ms) / 1000),
  })
  const changed = mode === 'trim' ? from > 0 || to < last : true
  const pending = trim.isPending || split.isPending
  const failure = trim.error ?? split.error
  const save = () => {
    if (mode === 'trim') {
      trim.mutate(
        {
          ...(from > 0 ? { start: new Date(fixes[from]!.ms).toISOString() } : {}),
          ...(to < last ? { end: new Date(fixes[to]!.ms).toISOString() } : {}),
        },
        { onSuccess: () => void navigate(trackUrl, { replace: true }) },
      )
    } else {
      split.mutate(new Date(fixes[cut]!.ms).toISOString(), { onSuccess: () => void navigate(trackUrl, { replace: true }) })
    }
  }

  const map =
    mode === 'trim' ? (
      <BoatMap key={track.id} ghost={line(fixes)} track={line(fixes.slice(from, to + 1))} start={pos(fixes[from]!)} end={pos(fixes[to]!)} fitKey={track.id} instant />
    ) : (
      <BoatMap key={track.id} ghost={line(fixes)} track={line(fixes.slice(0, cut + 1))} start={pos(fixes[0]!)} end={pos(fixes[cut]!)} fitKey={track.id} instant />
    )

  const kept = span(from, to)
  const first = span(0, cut)
  const second = span(cut + 1, last)
  return (
    <EditShell track={track} trackUrl={trackUrl} map={map}>
      <Tabs<Mode>
        label={t('edit.title')}
        selected={mode}
        onSelect={(m) => {
          trim.reset()
          split.reset()
          setMode(m)
        }}
        tabs={[
          {
            key: 'trim',
            label: t('edit.trim'),
            content: () => (
              <section className="edit-panel">
                <p className="muted">{t('edit.trimText')}</p>
                <Slider label={t('edit.newStart')} value={from} max={last} fixes={fixes} firstDay={firstDay} onChange={(v) => setFrom(Math.min(v, to - 1))} />
                <Slider label={t('edit.newEnd')} value={to} max={last} fixes={fixes} firstDay={firstDay} onChange={(v) => setTo(Math.max(v, from + 1))} />
                <dl className="edit-summary">
                  <dt>{t('edit.keeps')}</dt>
                  <dd><Span {...kept} /></dd>
                  {from > 0 ? (
                    <>
                      <dt>{t('edit.hidesBefore')}</dt>
                      <dd><Span {...span(0, from)} /></dd>
                    </>
                  ) : null}
                  {to < last ? (
                    <>
                      <dt>{t('edit.hidesAfter')}</dt>
                      <dd><Span {...span(to, last)} /></dd>
                    </>
                  ) : null}
                </dl>
                <p className="muted edit-note">{t('edit.trimNote')}</p>
              </section>
            ),
          },
          {
            key: 'split',
            label: t('edit.split'),
            content: () => (
              <section className="edit-panel">
                <p className="muted">{t('edit.splitText')}</p>
                <Slider label={t('edit.splitAfter')} value={cut} max={last} fixes={fixes} firstDay={firstDay} onChange={(v) => setCut(Math.min(Math.max(v, 1), last - 2))} />
                <dl className="edit-summary">
                  <dt>{t('edit.firstTrack')}</dt>
                  <dd><Span {...first} /></dd>
                  <dt>{t('edit.secondTrack')}</dt>
                  <dd><Span {...second} /></dd>
                </dl>
                <p className="muted edit-note">{t('edit.splitNote')}</p>
              </section>
            ),
          },
        ]}
      />
      {failure ? (
        <p className="form-error" role="alert">
          {t('edit.failed', { message: isApiError(failure) ? failure.message : errorText(failure) })}
        </p>
      ) : null}
      <div className="form-actions edit-actions" data-unsaved={changed || undefined}>
        <Link className="button-quiet" to={trackUrl}>
          {t('common.cancel')}
        </Link>
        <button type="button" className="button-primary" disabled={!changed || pending} onClick={save}>
          {mode === 'trim' ? t('edit.saveTrim') : t('edit.saveSplit')}
        </button>
      </div>
    </EditShell>
  )
}

function EditShell({ track, trackUrl, map, children }: { track: TrackDetail; trackUrl: string; map?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="dash track-page replay-page edit-page">
      <header className="dash-header">
        <div className="dash-title">
          <Link className="back-link" to={trackUrl}>
            <Icon name="back" size={16} />
            {t('replay.back')}
          </Link>
          <h1>{trackRoute(track)}</h1>
          <p className="muted track-date">
            {formatDate(track.start.ts)} · {t('edit.title')}
          </p>
        </div>
      </header>
      {map ? <div className="dash-map">{map}</div> : null}
      <div className="dash-panel">
        <div className="tab-panel track-panel">{children}</div>
      </div>
    </div>
  )
}

/** A part of the track: its times, then distance and duration. */
function Span({ from, to, distance, duration }: { from: string; to: string; distance: string; duration: string }) {
  return (
    <>
      <span className="edit-span-time">{t('edit.spanTime', { from, to })}</span>
      <span className="muted">{t('edit.spanSize', { distance, duration })}</span>
    </>
  )
}

/** A slider over the track's positions, showing the time and the distance from the start. */
function Slider({
  label,
  value,
  max,
  fixes,
  firstDay,
  onChange,
}: {
  label: string
  value: number
  max: number
  fixes: Fix[]
  firstDay: string
  onChange: (v: number) => void
}) {
  const id = useId()
  const f = fixes[value]!
  const text = `${when(f.ms, firstDay)} · ${formatDistance(f.run)}`
  return (
    <div className="edit-slider">
      <label htmlFor={id}>
        {label} <span className="edit-slider-value">{text}</span>
      </label>
      <input
        id={id}
        className="replay-scrub"
        type="range"
        min={0}
        max={max}
        step={1}
        value={value}
        aria-valuetext={text}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  )
}
