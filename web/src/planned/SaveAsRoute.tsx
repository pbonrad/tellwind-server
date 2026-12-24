import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import type { TrackDetail } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { shortEndName, trackRoute } from '../dashboard/values.ts'
import { formatDate } from '../format/time.ts'
import { formatDistance } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'
import type { BackState } from '../tracks/TrackPage.tsx'
import { useRouteFromTrack, useRoutes } from './queries.ts'
import { routeTitle } from './text.ts'

/** Track page: keeps the way sailed as a planned route and opens it (the one already saved, the second time). Asks first (UX review U7). */
export function SaveAsRoute({ boatId, track }: { boatId: string; track: TrackDetail }) {
  const [asking, setAsking] = useState(false)
  return (
    <>
      <button type="button" className="button-secondary button-icon" aria-haspopup="dialog" aria-label={t('route.fromTrack')} title={t('route.fromTrack')} onClick={() => setAsking(true)}>
        <Icon name="routes" size={18} />
      </button>
      {asking ? <SaveDialog boatId={boatId} track={track} onClose={() => setAsking(false)} /> : null}
    </>
  )
}

/** Names the ends, and the routes that already join the same places, either way. */
function SaveDialog({ boatId, track, onClose }: { boatId: string; track: TrackDetail; onClose: () => void }) {
  const save = useRouteFromTrack(boatId)
  const navigate = useNavigate()
  const base = `/boats/${encodeURIComponent(boatId)}`
  const state = { back: { to: `${base}/tracks/${encodeURIComponent(track.id)}`, label: trackRoute(track) } } satisfies BackState
  const joins = (a: string | undefined, b: string | undefined) => a !== undefined && b !== undefined && a === track.start.place?.name && b === track.end.place?.name
  const same = (useRoutes(boatId).data ?? []).filter(
    (r) => joins(r.start.place?.name, r.end.place?.name) || joins(r.end.place?.name, r.start.place?.name),
  )
  return (
    <Dialog
      title={t('route.fromTrackTitle')}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="button-primary"
            disabled={save.isPending}
            onClick={() => save.mutate(track.id, { onSuccess: ({ route }) => void navigate(`${base}/routes/${encodeURIComponent(route.id)}`, { state }) })}
          >
            {t('route.fromTrack')}
          </button>
        </>
      }
    >
      <p>{t('route.fromTrackText', { start: shortEndName(track.start), end: shortEndName(track.end) })}</p>
      {same.length ? (
        <>
          <p>{t('route.fromTrackAlready')}</p>
          <ul className="dialog-names">
            {same.map((r) => (
              <li key={r.id}>
                <Link to={`${base}/routes/${encodeURIComponent(r.id)}`} state={state}>
                  {routeTitle(r)}
                </Link>
                <span className="muted">
                  {formatDistance(r.distance)} · {t('routes.added', { date: formatDate(r.createdAt) })}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {save.error ? (
        <p className="form-error" role="alert">
          {errorText(save.error)}
        </p>
      ) : null}
    </Dialog>
  )
}
