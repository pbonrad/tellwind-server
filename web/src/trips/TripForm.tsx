import { useId, useState, type FormEvent } from 'react'
import { isApiError } from '../api/client.ts'
import type { Trip, TripInput } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { fromLocalInput, toLocalInput } from '../format/time.ts'
import { t } from '../i18n/index.ts'

/** A new trip starts today and lasts a week (to the end of the 7th day), in the browser's time zone. */
function defaults(): { start: string; end: string } {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 6)
  end.setHours(23, 59, 0, 0)
  return { start: toLocalInput(start), end: toLocalInput(end) }
}

/**
 * Create or edit a trip: title, description, start and end (date and time in the browser's time
 * zone). Every track lying entirely within [start, end] belongs to it.
 */
export function TripForm({
  trip,
  busy,
  error,
  onSave,
  onClose,
}: {
  trip?: Trip
  busy: boolean
  error: unknown
  onSave: (input: TripInput) => void
  onClose: () => void
}) {
  const initial = trip ? { start: toLocalInput(trip.start), end: toLocalInput(trip.end) } : defaults()
  const [title, setTitle] = useState(trip?.title ?? '')
  const [description, setDescription] = useState(trip?.description ?? '')
  const [start, setStart] = useState(initial.start)
  const [end, setEnd] = useState(initial.end)
  const formId = useId()
  const startIso = fromLocalInput(start)
  const endIso = fromLocalInput(end)
  const order = startIso && endIso && endIso <= startIso ? t('trip.endBeforeStart') : undefined
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim() || !startIso || !endIso || order) return
    onSave({ title: title.trim(), description: description.trim(), start: startIso, end: endIso })
  }
  const message = error ? (isApiError(error) ? error.message : error instanceof Error ? error.message : String(error)) : undefined
  return (
    <Dialog
      title={trip ? t('trip.editTitle') : t('trip.newTitle')}
      className="dialog-wide"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" form={formId} className="button-primary" disabled={busy || !title.trim() || !startIso || !endIso || !!order}>
            {trip ? t('trip.save') : t('trip.create')}
          </button>
        </>
      }
    >
      <form id={formId} className="trip-form" onSubmit={submit}>
        <label className="field">
          <span>{t('trip.title')}</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} autoFocus />
        </label>
        <div className="trip-form-dates">
          <label className="field">
            <span>{t('trip.start')}</span>
            <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />
          </label>
          <label className="field">
            <span>{t('trip.end')}</span>
            <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required aria-invalid={!!order} />
          </label>
        </div>
        {order ? <p className="form-error">{order}</p> : null}
        <label className="field">
          <span>{t('trip.description')}</span>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={10000} rows={4} />
        </label>
        <p className="muted trip-form-hint">{t('trip.membersHint')}</p>
        {message ? (
          <p className="form-error" role="alert">
            {message}
          </p>
        ) : null}
      </form>
    </Dialog>
  )
}
