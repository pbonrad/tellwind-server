import { useNavigate } from 'react-router'
import type { TrackDetail } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { trackRoute } from '../dashboard/values.ts'
import { t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'
import type { BackState } from '../tracks/TrackPage.tsx'
import { useRouteFromTrack } from './queries.ts'

/** Track page: keeps the way sailed as a planned route and opens it (the one already saved, the second time). */
export function SaveAsRoute({ boatId, track }: { boatId: string; track: TrackDetail }) {
  const save = useRouteFromTrack(boatId)
  const navigate = useNavigate()
  const base = `/boats/${encodeURIComponent(boatId)}`
  return (
    <>
      <button
        type="button"
        className="button-secondary button-icon"
        disabled={save.isPending}
        aria-label={t('route.fromTrack')}
        title={t('route.fromTrack')}
        onClick={() =>
          save.mutate(track.id, {
            onSuccess: ({ route }) =>
              void navigate(`${base}/routes/${encodeURIComponent(route.id)}`, {
                state: { back: { to: `${base}/tracks/${encodeURIComponent(track.id)}`, label: trackRoute(track) } } satisfies BackState,
              }),
          })
        }
      >
        <Icon name="routes" size={18} />
      </button>
      {save.error ? (
        <Dialog
          title={t('route.fromTrackFailed')}
          onClose={() => save.reset()}
          actions={
            <button type="button" className="button-primary" onClick={() => save.reset()}>
              {t('common.close')}
            </button>
          }
        >
          <p role="alert">{errorText(save.error)}</p>
        </Dialog>
      ) : null}
    </>
  )
}
