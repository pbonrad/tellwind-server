import { useId, useState, type FormEvent } from 'react'
import type { Trip, TripInput } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { fromLocalInput, toLocalInput } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'

/** Days of the browser's time zone: a trip runs from the start of its first day to the end of its last. */
const dayOf = (v: Date | string) => toLocalInput(v).slice(0, 10)

/** The instant for the day chosen; a trip whose day was not changed keeps its exact time (set through the API, an import or before 2026-12-23). */
function instant(day: string, time: '00:00' | '23:59', saved: string | undefined): string | undefined {
  return saved && dayOf(saved) === day ? saved : day ? fromLocalInput(`${day}T${time}`) : undefined
}

/** A trip's fields while they are typed: `start` and `end` are days (owner's wish 2026-12-23: no times). */
export interface TripDraft {
  title: string
  description: string
  start: string
  end: string
}

/** The fields of a trip; a new one starts today and lasts a week. */
export function draftOf(trip?: Trip): TripDraft {
  if (trip) return { title: trip.title, description: trip.description, start: dayOf(trip.start), end: dayOf(trip.end) }
  const start = new Date()
  const end = new Date(start)
  end.setDate(end.getDate() + 6)
  return { title: '', description: '', start: dayOf(start), end: dayOf(end) }
}

/** What to save, null while something is missing; `order`: the end lies before the start. */
export function tripInput(draft: TripDraft, trip?: Trip): { input: TripInput | null; order: boolean } {
  const title = draft.title.trim()
  const start = instant(draft.start, '00:00', trip?.start)
  const end = instant(draft.end, '23:59', trip?.end)
  const order = !!start && !!end && end <= start
  return { input: title && start && end && !order ? { title, description: draft.description.trim(), start, end } : null, order }
}

/**
 * A new trip: title, first and last day (a date field's calendar also closes with the day picked), description. Every
 * track lying entirely within [start, end] belongs to it. An existing trip is edited in its place on its page (TripPage).
 */
export function TripForm({ busy, error, onSave, onClose }: { busy: boolean; error: unknown; onSave: (input: TripInput) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(() => draftOf())
  const set = (change: Partial<TripDraft>) => setDraft({ ...draft, ...change })
  const formId = useId()
  const { input, order } = tripInput(draft)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (input) onSave(input)
  }
  return (
    <Dialog
      title={t('trip.newTitle')}
      className="dialog-wide"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" form={formId} className="button-primary" disabled={busy || !input}>
            {t('trip.create')}
          </button>
        </>
      }
    >
      <form id={formId} className="trip-form" onSubmit={submit}>
        <label className="field">
          <span>{t('trip.title')}</span>
          <input value={draft.title} onChange={(e) => set({ title: e.target.value })} required maxLength={200} autoFocus />
        </label>
        <div className="trip-form-dates">
          <label className="field">
            <span>{t('trip.start')}</span>
            <input type="date" value={draft.start} onChange={(e) => set({ start: e.target.value })} required />
          </label>
          <label className="field">
            <span>{t('trip.end')}</span>
            <input type="date" value={draft.end} min={draft.start} onChange={(e) => set({ end: e.target.value })} required aria-invalid={order} />
          </label>
        </div>
        {order ? <p className="form-error">{t('trip.endBeforeStart')}</p> : null}
        <label className="field">
          <span>{t('trip.description')}</span>
          <textarea value={draft.description} onChange={(e) => set({ description: e.target.value })} maxLength={10000} rows={4} />
        </label>
        <p className="muted trip-form-hint">{t('trip.membersHint')}</p>
        {error ? (
          <p className="form-error" role="alert">
            {errorText(error)}
          </p>
        ) : null}
      </form>
    </Dialog>
  )
}
