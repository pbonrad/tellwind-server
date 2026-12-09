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
export function TrackOverview({ track, label }: { track: Track; label?: ReactNode }) {
  return (
    <section className="track-summary" aria-label={t('track.summary')}>
      {label ? <h2 className="section-label">{label}</h2> : null}
      <div className="track-stats">
        <Stat label={t('dash.duration')} text={formatDuration(track.durationSeconds)} />
        <Stat label={t('dash.distance')} text={formatDistance(track.distance)} />
        <Stat label={t('dash.avgSpeed')} text={formatSpeed(track.avgSpeed)} />
        <Stat label={t('track.maxSpeed')} text={formatSpeed(track.maxSpeed)} />
      </div>
      {track.trueWind ? (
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
 * the boat, still sailing.
 */
export function TrackEnds({ track, boatId, underway }: { track: Track; boatId?: string; underway: boolean }) {
  const [editing, setEditing] = useState<EndKey | null>(null)
  // after "back to automatic" the server looks the name up again: say so instead of showing the position
  const [lookingUp, setLookingUp] = useState<Partial<Record<EndKey, number>>>({})
  useEffect(() => {
    const until = Math.max(0, ...Object.values(lookingUp).map((v) => v ?? 0))
    if (until <= Date.now()) return
    const timer = setTimeout(() => setLookingUp({}), until - Date.now())
    return () => clearTimeout(timer)
  }, [lookingUp])

  const row = (key: EndKey, end: TrackEnd) => {
    const label = key === 'start' ? t('track.start') : t('track.end')
    return (
      <li key={key}>
        <PinIcon kind={key} home={end.home} />
        <span className="end-name">
          <span className="visually-hidden">{label}: </span>
          {!end.place && (lookingUp[key] ?? 0) > Date.now() ? (
            <span className="muted" role="status">
              {t('track.lookingUp')}
            </span>
          ) : (
            <FlaggedName end={end} />
          )}
          {end.placeEdited ? <span className="badge">{t('track.placeEdited')}</span> : null}
          {boatId !== undefined && editing !== key ? (
            <button
              type="button"
              className="icon-button end-edit"
              onClick={() => setEditing(key)}
              aria-label={`${t('track.editPlace')}: ${label}`}
              title={t('track.editPlace')}
            >
              <Icon name="pencil" size={15} />
            </button>
          ) : null}
        </span>
        <span className="end-time muted">{formatDateTime(end.ts)}</span>
        {boatId !== undefined && editing === key ? (
          <PlaceEdit
            boatId={boatId}
            trackId={track.id}
            which={key}
            end={end}
            onDone={(automatic) => {
              setEditing(null)
              if (automatic) setLookingUp((l) => ({ ...l, [key]: Date.now() + 90_000 }))
            }}
          />
        ) : null}
      </li>
    )
  }

  return (
    <section className="track-places" aria-label={t('track.places')}>
      <ol className="track-ends">
        {row('start', track.start)}
        {underway ? (
          <li>
            <PinIcon kind="boat" />
            <span className="end-name">{t('dash.underway')}</span>
            <span className="end-time muted">{formatTime(track.end.ts)}</span>
          </li>
        ) : track.ended ? (
          row('end', track.end)
        ) : null}
      </ol>
    </section>
  )
}

function PlaceEdit({
  boatId,
  trackId,
  which,
  end,
  onDone,
}: {
  boatId: string
  trackId: string
  which: EndKey
  end: TrackEnd
  onDone: (automatic: boolean) => void
}) {
  const update = useUpdateTrack(boatId, trackId)
  const save = (place: PlaceInput | null) =>
    update.mutate(which === 'start' ? { startPlace: place } : { endPlace: place }, { onSuccess: () => onDone(place === null) })
  return (
    <div className="track-end-form">
      <PlaceForm
        initial={end.place}
        busy={update.isPending}
        error={update.error?.message}
        onCancel={() => {
          update.reset()
          onDone(false)
        }}
        onSave={save}
        {...(end.placeEdited ? { onAutomatic: () => save(null) } : {})}
      />
    </div>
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
