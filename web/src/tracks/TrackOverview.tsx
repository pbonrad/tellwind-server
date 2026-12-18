import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { PlaceInput, Track, TrackEnd } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { formatDateTime, formatTime } from '../format/time.ts'
import { formatDistance, formatDuration, formatSpeed, formatWindSpeed } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { FlaggedName } from '../stats/flags.tsx'
import { EngineSplit } from './EngineSplit.tsx'
import { windRange } from './TracksPage.tsx'
import { useUpdateTrack } from './queries.ts'

/**
 * A track in numbers, the same block on the dashboard, the track page and share pages: duration,
 * distance, average and top speed, the true wind, sailed and motored. `label` heads it (the
 * dashboard's "Current track ›" link).
 */
/** `wind` false: without the true wind line (the track page, 0.20: its Weather tab's tiles have it). */
export function TrackOverview({ track, label, wind = true }: { track: Track; label?: ReactNode; wind?: boolean }) {
  return (
    <section className="track-summary" aria-label={t('track.summary')}>
      {label ? <h2 className="section-label">{label}</h2> : null}
      <div className="track-stats">
        <Stat label={t('dash.duration')} text={formatDuration(track.durationSeconds)} />
        <Stat label={t('dash.distance')} text={formatDistance(track.distance)} />
        <Stat label={t('dash.avgSpeed')} text={formatSpeed(track.avgSpeed)} />
        <Stat label={t('track.maxSpeed')} text={formatSpeed(track.maxSpeed)} />
      </div>
      {wind && track.trueWind ? (
        <p className="track-wind">
          <span className="muted">{t('tracks.tws')}</span> {windRange(track.trueWind)}
          {track.trueWind.gust !== null ? (
            <>
              {' · '}
              <span className="muted">{t('track.gustsUpTo')}</span> {formatWindSpeed(track.trueWind.gust)}
            </>
          ) : null}
        </p>
      ) : null}
      <EngineSplit engine={track.engine} />
    </section>
  )
}

export function Stat({ label, text }: { label: string; text: string }) {
  return (
    <div className="stat">
      <span className="stat-value">{text}</span>
      <span className="stat-label">{label}</span>
    </div>
  )
}

type EndKey = 'start' | 'end'

/**
 * Start and end, one line each: pin (the home harbour's own), flag, name, time. With `boatId`
 * (owner and crew) a pencil corrects a name, or sets it back to automatic. `underway`: the end is
 * the boat, still sailing. `destination`: the line below it, where the boat is bound for.
 */
export function TrackEnds({ track, boatId, underway, destination }: { track: Track; boatId?: string; underway: boolean; destination?: ReactNode }) {
  const update = useUpdateTrack(boatId ?? '', track.id)
  const row = (key: EndKey) => (
    <EndRow
      kind={key}
      end={track[key]}
      time={formatDateTime(track[key].ts)}
      {...(boatId !== undefined
        ? { onSave: (place: PlaceInput | null) => update.mutateAsync(key === 'start' ? { startPlace: place } : { endPlace: place }) }
        : {})}
    />
  )
  return (
    <section className="track-places" aria-label={t('track.places')}>
      <ol className="track-ends">
        {row('start')}
        {underway ? (
          <li>
            <PinIcon kind="boat" />
            <span className="end-name">{t('dash.underway')}</span>
            <span className="end-time muted">{formatTime(track.end.ts)}</span>
          </li>
        ) : track.ended ? (
          row('end')
        ) : null}
        {destination}
      </ol>
    </section>
  )
}

/**
 * One end of a track or planned route. With `onSave` a pencil opens the form; `null` = back to the
 * automatic name, which the server looks up again: the row says so instead of showing the position.
 */
export function EndRow({
  kind,
  end,
  time,
  onSave,
}: {
  kind: EndKey
  end: Pick<TrackEnd, 'position' | 'place' | 'placeEdited' | 'home'>
  time?: string
  onSave?: (place: PlaceInput | null) => Promise<unknown>
}) {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [lookingUp, setLookingUp] = useState(false)
  useEffect(() => {
    if (!lookingUp) return
    const timer = setTimeout(() => setLookingUp(false), 90_000)
    return () => clearTimeout(timer)
  }, [lookingUp])
  const label = kind === 'start' ? t('track.start') : t('track.end')
  const save = async (place: PlaceInput | null) => {
    setBusy(true)
    setError(undefined)
    try {
      await onSave?.(place)
      setEditing(false)
      setLookingUp(place === null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <li>
      <PinIcon kind={kind} home={end.home} />
      <span className="end-name">
        <span className="visually-hidden">{label}: </span>
        {!end.place && lookingUp ? (
          <span className="muted" role="status">
            {t('track.lookingUp')}
          </span>
        ) : (
          <FlaggedName end={end} />
        )}
        {end.placeEdited ? <span className="badge">{t('track.placeEdited')}</span> : null}
        {onSave && !editing ? (
          <button
            type="button"
            className="icon-button end-edit"
            onClick={() => setEditing(true)}
            aria-label={`${t('track.editPlace')}: ${label}`}
            title={t('track.editPlace')}
          >
            <Icon name="pencil" size={15} />
          </button>
        ) : null}
      </span>
      {time ? <span className="end-time muted">{time}</span> : null}
      {onSave && editing ? (
        <div className="track-end-form">
          <PlaceForm
            initial={end.place}
            busy={busy}
            error={error}
            onCancel={() => {
              setError(undefined)
              setEditing(false)
            }}
            onSave={(place) => void save(place)}
            {...(end.placeEdited ? { onAutomatic: () => void save(null) } : {})}
          />
        </div>
      ) : null}
    </li>
  )
}

function PlaceForm({
  initial,
  busy,
  error,
  onSave,
  onCancel,
  onAutomatic,
}: {
  initial: TrackEnd['place']
  busy: boolean
  error: string | undefined
  onSave: (place: PlaceInput) => void
  onCancel: () => void
  /** Only for a corrected name: drop the correction, look the place up again. */
  onAutomatic?: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [state, setState] = useState(initial?.state ?? '')
  const [country, setCountry] = useState(initial?.country ?? '')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    onSave({ name: name.trim(), country: country.trim().toUpperCase(), ...(state.trim() ? { state: state.trim() } : {}) })
  }
  return (
    <form className="place-form" onSubmit={submit}>
      <label className="field">
        <span>{t('track.placeName')}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} autoFocus />
      </label>
      <div className="place-form-row">
        <label className="field">
          <span>{t('track.placeState')}</span>
          <input value={state} onChange={(e) => setState(e.target.value)} maxLength={200} />
        </label>
        <label className="field field-short">
          <span>{t('track.placeCountry')}</span>
          <input
            value={country}
            onChange={(e) => setCountry(e.target.value.toUpperCase())}
            required
            pattern="[A-Za-z]{2}"
            maxLength={2}
            title={t('track.placeCountryHint')}
          />
        </label>
      </div>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" className="button-primary" disabled={busy}>
          {t('track.savePlace')}
        </button>
        <button type="button" className="button-quiet" onClick={onCancel}>
          {t('common.cancel')}
        </button>
        {onAutomatic ? (
          <button type="button" className="button-quiet form-actions-end" disabled={busy} onClick={onAutomatic}>
            <Icon name="undo" size={16} />
            {t('track.automaticPlace')}
          </button>
        ) : null}
      </div>
    </form>
  )
}
