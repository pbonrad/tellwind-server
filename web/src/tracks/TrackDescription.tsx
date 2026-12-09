import { useState, type FormEvent } from 'react'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { useUpdateTrack } from './queries.ts'

/** Longest description the server takes (api.yaml TrackUpdate). */
const MAX_LENGTH = 10_000

/**
 * A track's description with the owner's line breaks. With `boatId` (owner and crew) a pencil opens
 * the edit dialog, and an empty one offers "Add a description"; without it (share pages) it is
 * read-only and nothing shows when it is empty.
 */
export function TrackDescription({ track, boatId }: { track: { id: string; description: string }; boatId?: string }) {
  const [editing, setEditing] = useState(false)
  if (!track.description && boatId === undefined) return null
  return (
    <section className="track-description" aria-label={t('track.description')}>
      {track.description ? (
        <>
          <div className="section-head">
            <h2 className="section-label">{t('track.description')}</h2>
            {boatId !== undefined ? (
              <button
                type="button"
                className="icon-button"
                onClick={() => setEditing(true)}
                aria-label={t('track.editDescription')}
                title={t('track.editDescription')}
              >
                <Icon name="pencil" size={16} />
              </button>
            ) : null}
          </div>
          <p>{track.description}</p>
        </>
      ) : (
        <button type="button" className="button-quiet track-description-add" onClick={() => setEditing(true)}>
          <Icon name="plus" size={16} />
          {t('track.addDescription')}
        </button>
      )}
      {editing && boatId !== undefined ? (
        <DescriptionDialog boatId={boatId} track={track} onClose={() => setEditing(false)} />
      ) : null}
    </section>
  )
}

function DescriptionDialog({
  boatId,
  track,
  onClose,
}: {
  boatId: string
  track: { id: string; description: string }
  onClose: () => void
}) {
  const update = useUpdateTrack(boatId, track.id)
  const [text, setText] = useState(track.description)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    update.mutate({ description: text.trim() }, { onSuccess: onClose })
  }
  return (
    <Dialog
      title={t('track.description')}
      onClose={onClose}
      className="dialog-wide"
      actions={
        <>
          <button type="submit" form="track-description-form" className="button-primary" disabled={update.isPending}>
            {t('track.saveDescription')}
          </button>
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </>
      }
    >
      <form id="track-description-form" onSubmit={submit}>
        <label className="field">
          <span>{t('track.descriptionHint')}</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_LENGTH} rows={6} autoFocus />
        </label>
        {update.error ? (
          <p className="form-error" role="alert">
            {update.error.message}
          </p>
        ) : null}
      </form>
    </Dialog>
  )
}
