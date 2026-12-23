import { useState } from 'react'
import { Link } from 'react-router'
import type { PlannedRoute } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDateRange } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'
import { legTitle } from './legs.ts'
import { useAppendLeg, useTrips } from './queries.ts'

/** A route page's "Add to trip": the direction, then a trip that is on or planned; the route becomes its last leg. */
export function AddToTrip({ boatId, route }: { boatId: string; route: PlannedRoute }) {
  const [open, setOpen] = useState(false)
  const [reverse, setReverse] = useState(false)
  const trips = useTrips(boatId)
  const append = useAppendLeg(boatId)
  const base = `/boats/${encodeURIComponent(boatId)}/trips`
  // the next one first
  const ahead = (trips.data ?? []).filter((trip) => trip.state !== 'past').reverse()
  const close = () => {
    setOpen(false)
    append.reset()
  }
  const directions = [
    { value: false, title: legTitle({ from: route.start, to: route.end }) },
    { value: true, title: legTitle({ from: route.end, to: route.start }) },
  ]
  return (
    <>
      <button type="button" className="button-secondary button-icon" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={t('legs.addToTrip')} title={t('legs.addToTrip')}>
        <Icon name="trips" size={18} />
      </button>
      {open ? (
        <Dialog
          title={t('legs.addToTrip')}
          onClose={close}
          actions={
            <button type="button" className="button-quiet" onClick={close}>
              {t('common.close')}
            </button>
          }
        >
          {append.data ? (
            <p role="status">
              {t('legs.addedToTrip')}{' '}
              <Link to={`${base}/${encodeURIComponent(append.data.id)}`}>{append.data.title}</Link>
            </p>
          ) : !ahead.length ? (
            <p>
              {t('legs.noTrips')} <Link to={base}>{t('legs.toTrips')}</Link>
            </p>
          ) : (
            <>
              <fieldset className="leg-direction">
                <legend>{t('legs.direction')}</legend>
                {directions.map((d) => (
                  <label key={String(d.value)}>
                    <input type="radio" name="leg-direction" checked={reverse === d.value} onChange={() => setReverse(d.value)} />
                    {d.title}
                  </label>
                ))}
              </fieldset>
              <ul className="leg-options" aria-label={t('nav.trips')}>
                {ahead.map((trip) => (
                  <li key={trip.id}>
                    <button type="button" disabled={append.isPending} onClick={() => append.mutate({ tripId: trip.id, leg: { routeId: route.id, reverse } })}>
                      <span className="leg-name">{trip.title}</span>
                      <span className="leg-details muted">{formatDateRange(trip.start, trip.end)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {append.error ? (
            <p className="form-error" role="alert">
              {errorText(append.error)}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </>
  )
}
