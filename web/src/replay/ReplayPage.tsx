import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, useOutletContext, useParams } from 'react-router'
import type { TrackDetail, UserBoat } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { usePageTitle } from '../app/title.ts'
import { Icon } from '../components/Icon.tsx'
import { Batteries, ConditionsRow, Instruments, Tiles, type LiveValues } from '../dashboard/DashboardPage.tsx'
import { trackRoute } from '../dashboard/values.ts'
import { formatDate, formatTime } from '../format/time.ts'
import { formatDistance, formatDuration } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { useTrack, useTrackRecords } from '../tracks/queries.ts'
import { defaultSpeed, frameAt, prepareReplay, SPEEDS, type Replay } from './replay.ts'
import { VideoDialog } from './VideoDialog.tsx'

/**
 * `/boats/:boatId/tracks/:trackId/replay`: a finished track played back like the live dashboard:
 * the boat moves along the line, the instruments show what they showed then. Speed and time can
 * be changed while it plays.
 */
export function ReplayPage() {
  const boat = useOutletContext<UserBoat>()
  const { trackId = '' } = useParams()
  const track = useTrack(boat.id, trackId)
  const records = useTrackRecords(boat.id, trackId)
  usePageTitle(t('replay.title'), track.data ? trackRoute(track.data) : t('nav.tracks'), boatName(boat))

  const replay = useMemo(
    () => (track.data && records.data ? prepareReplay(track.data, records.data.filter((r) => r !== null), track.data.weather) : undefined),
    [track.data, records.data],
  )
  if (track.isPending || records.isPending) return <Loading />
  if (showError(track) || !track.data) return <ErrorMessage error={track.error} onRetry={() => void track.refetch()} />
  if (showError(records) || !replay) return <ErrorMessage error={records.error} onRetry={() => void records.refetch()} />
  return <Player boatId={boat.id} boatName={boatName(boat)} track={track.data} replay={replay} />
}

/** Plays the replay: a clock that runs `speed` times real time, redrawn about 30 times a second. */
function useClock(replay: Replay, speed: number) {
  const [ms, setMs] = useState(replay.start)
  const [playing, setPlaying] = useState(false)
  const msRef = useRef(ms)
  msRef.current = ms

  useEffect(() => {
    if (!playing) return
    let frame = 0
    let last = performance.now()
    let drawn = last
    let at = msRef.current
    let lastSet = at
    const tick = (now: number) => {
      if (msRef.current !== lastSet) at = msRef.current // moved on the timeline while playing
      at = Math.min(replay.end, at + (now - last) * speed)
      last = now
      if (at >= replay.end) {
        setMs(replay.end)
        setPlaying(false)
        return
      }
      if (now - drawn >= 33) {
        drawn = now
        lastSet = at
        setMs(at)
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, speed, replay])

  const play = () => {
    if (msRef.current >= replay.end) setMs(replay.start) // at the end: from the start again
    setPlaying(true)
  }
  return { ms, setMs, playing, play, pause: () => setPlaying(false) }
}

function Player({ boatId, boatName, track, replay }: { boatId: string; boatName: string; track: TrackDetail; replay: Replay }) {
  const { engine } = useOutletContext<UserBoat>()
  const [speed, setSpeed] = useState(() => defaultSpeed(track.durationSeconds))
  const [video, setVideo] = useState(false)
  const clock = useClock(replay, speed)
  const frame = useMemo(() => frameAt(replay, clock.ms), [replay, clock.ms])
  const atEnd = clock.ms >= replay.end
  const timeId = useId()
  const speedId = useId()

  // what the dashboard reads, as it was at this moment
  const values: LiveValues = {
    latest: frame.latest,
    weather: frame.weather,
    track: { ...track, durationSeconds: frame.elapsed, distance: frame.distance, avgSpeed: frame.avgSpeed ?? 0 },
  }
  const trackUrl = `/boats/${encodeURIComponent(boatId)}/tracks/${encodeURIComponent(track.id)}`

  return (
    <div className="dash track-page replay-page">
      <header className="dash-header">
        <div className="dash-title">
          <Link className="back-link" to={trackUrl}>
            <Icon name="back" size={16} />
            {t('replay.back')}
          </Link>
          <h1>{trackRoute(track)}</h1>
          <p className="muted track-date">
            {formatDate(track.start.ts)} · {t('replay.title')}
          </p>
        </div>
      </header>
      <div className="dash-map">
        <BoatMap
          key={track.id}
          ghost={track.geometry}
          track={frame.sailed}
          start={track.start.position}
          end={atEnd ? track.end.position : null}
          startHome={track.start.home}
          endHome={track.end.home}
          boat={frame.position ? { position: frame.position, direction: frame.direction } : null}
          fitKey={track.id}
          instant
        />
      </div>
      <div className="dash-panel">
        <div className="tab-panel track-panel">
          <section className="replay-player" aria-label={t('replay.player')}>
            <div className="replay-row">
              <button
                type="button"
                className="button-primary replay-play"
                onClick={clock.playing ? clock.pause : clock.play}
                aria-label={clock.playing ? t('replay.pause') : atEnd ? t('replay.again') : t('replay.play')}
                title={clock.playing ? t('replay.pause') : atEnd ? t('replay.again') : t('replay.play')}
              >
                <Icon name={clock.playing ? 'pause' : atEnd ? 'replay' : 'play'} size={22} />
              </button>
              <div className="replay-clock">
                <span className="replay-time">{formatTime(new Date(frame.ms))}</span>
                <span className="muted">
                  {t('replay.progress', { elapsed: formatDuration(frame.elapsed), total: formatDuration(track.durationSeconds) })}
                </span>
              </div>
              <label className="replay-speed" htmlFor={speedId}>
                <span className="visually-hidden">{t('replay.speed')}</span>
                <select id={speedId} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} title={t('replay.speed')}>
                  {SPEEDS.map((s) => (
                    <option key={s} value={s}>
                      {t('replay.speedOption', { n: s })}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="visually-hidden" htmlFor={timeId}>
              {t('replay.time')}
            </label>
            <input
              id={timeId}
              className="replay-scrub"
              type="range"
              min={replay.start}
              max={replay.end}
              step={1000}
              value={Math.round(clock.ms)}
              aria-valuetext={formatTime(new Date(frame.ms))}
              onChange={(e) => clock.setMs(Number(e.target.value))}
            />
            <div className="replay-row">
              <p className="replay-sailed">
                <span className="muted">{t('replay.sailed')}</span> {formatDistance(frame.distance)}
              </p>
              <button
                type="button"
                className="button-secondary replay-video"
                onClick={() => {
                  clock.pause()
                  setVideo(true)
                }}
              >
                <Icon name="download" size={18} />
                {t('video.button')}
              </button>
            </div>
          </section>
          {video ? <VideoDialog track={track} replay={replay} boatName={boatName} onClose={() => setVideo(false)} /> : null}
          {replay.fixes.length ? null : <p className="dash-note">{t('replay.noPositions')}</p>}
          <ConditionsRow d={values} />
          <Instruments d={values} />
          <Tiles d={values} />
          <Batteries d={values} engine={engine} />
        </div>
      </div>
    </div>
  )
}
