import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { TripDetail, TripLeg, UserBoat } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { formatEta } from '../format/eta.ts'
import { formatDistance, formatDuration } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { SetAsDestination } from '../planned/Destination.tsx'
import { ImportRoutes } from '../planned/ImportRoutes.tsx'
import { BestWindow } from '../planned/NextPassage.tsx'
import { useDestination } from '../planned/queries.ts'
import { errorText } from '../pages/misc.tsx'
import { DEFAULT_PLANNING_SPEED } from '../settings/PlanningCard.tsx'
import type { BackState } from '../tracks/TrackPage.tsx'
import { useLegEditor } from './EditLegs.tsx'
import { LegList, planProgress } from './LegList.tsx'
import { LegPicker } from './LegPicker.tsx'
import { choicesOf, legsBehind, sameHarbour, weatherDue, type LegChoice } from './legs.ts'
import { useSetLegs } from './queries.ts'

/** What is open: a route picked for the end of the list, first imported perhaps. */
type Open = 'pick' | 'import'

/**
 * The planned legs of a trip (owner's decisions 2026-12-23): routes in order, without days. In the place of
 * the sailed ones stand their tracks (`tracks`), as on any trip, and once the trip is over the plan is gone; the one being sailed says how far it is and when the boat arrives; the next one shows its best departure and, near its route, the button that makes it the
 * destination (only the user sets one). Owner and crew.
 */
export function TripLegs({ boat, trip, tracks, onHover }: { boat: UserBoat; trip: TripDetail; tracks: ReactNode; onHover: (index: number | null) => void }) {
  const [open, setOpen] = useState<Open | null>(null)
  // back from editing, the button has the focus again
  const [edited, setEdited] = useState(false)
  const editor = useLegEditor()
  const editing = !!editor.legs
  // the button that started it is gone: the focus goes to the list, and nothing scrolls
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (editing) box.current?.focus({ preventScroll: true })
  }, [editing])
  const save = useSetLegs(boat.id, trip.id)
  const { legs, plan } = trip
  // the one saved, also while the order is edited
  const next = legs.find((l) => l.state === 'next')
  const sailing = legs.find((l) => l.state === 'underway')
  // over: the tracks tell it all, like any past trip's
  if (trip.state === 'past') return null
  const behind = legs.slice(0, legsBehind(legs))
  const ahead = legs.slice(behind.length)
  const base = `/boats/${encodeURIComponent(boat.id)}`
  const back = { back: { to: `${base}/trips/${encodeURIComponent(trip.id)}`, label: trip.title } } satisfies BackState
  const speed = boat.planningSpeed ?? DEFAULT_PLANNING_SPEED
  const stopSeconds = legs.reduce((sum, l) => sum + l.stopSeconds, 0)
  const close = () => {
    setOpen(null)
    editor.stop()
    save.reset()
  }
  // the picker stays open: the end moves on, so the next one can be added
  const add = (leg: LegChoice) => save.mutateAsync([...choicesOf(legs), leg])
  // the leg being sailed opens the dashboard, as its track would
  const link = (leg: TripLeg) => (leg.state === 'underway' ? { to: base } : { to: `${base}/routes/${encodeURIComponent(leg.routeId)}${leg.reverse ? '?reverse=1' : ''}`, state: back })
  return (
    <section className="trip-legs" aria-labelledby="trip-legs-title">
      <h2 className="section-label" id="trip-legs-title">
        {t('legs.title')}
      </h2>
      {plan ? (
        <>
          <p className="legs-summary">
            {planProgress(plan)}
            <span className="muted">
              {' · '}
              {/* no current: a leg has no departure time (owner's decision 2026-12-27) */}
              {t(stopSeconds ? 'legs.durationStops' : 'legs.duration', { duration: formatDuration(plan.distance / speed + stopSeconds) })}
              {legs.length > 1 ? ` · ${t('legs.longest', { distance: formatDistance(Math.max(...legs.map((l) => l.distance))) })}` : null}
            </span>
          </p>
          {tracks}
          <div ref={box} className="leg-editor" {...(editor.legs ? { role: 'group', 'aria-label': t('legs.editTitle'), tabIndex: -1 } : {})}>
            <LegList
              legs={editor.legs ?? ahead}
              behind={behind}
              link={editor.legs ? undefined : link}
              actions={editor.legs ? editor.actions : undefined}
              keyOf={editor.legs ? editor.keyOf : undefined}
              onHover={onHover}
              below={(leg) =>
                leg.state === 'underway' && sailing ? (
                  <div className="leg-next">
                    <ToGo boatId={boat.id} leg={sailing} />
                  </div>
                ) : leg.state === 'next' && next && weatherDue(trip) ? (
                  // inert while the order is edited: it stays in its place, but nothing leads away from what is not saved
                  <div className="leg-next" inert={editing}>
                    <BestWindow boat={boat} routeId={next.routeId} reverse={next.reverse} back={back}>
                      <SetAsDestination boatId={boat.id} routeId={next.routeId} only={next.reverse} />
                    </BestWindow>
                  </div>
                ) : null
              }
            />
            {editor.legs && !editor.legs.length ? <p className="muted">{t('legs.allRemoved')}</p> : null}
          </div>
          {ahead.length ? <p className="muted legs-note">{t('legs.notForNavigation')}</p> : null}
        </>
      ) : (
        <p className="muted">{t('legs.none')}</p>
      )}
      <p className="visually-hidden" role="status">
        {editor.legs ? editor.said : ''}
      </p>
      {editor.legs && save.error ? (
        <p className="form-error" role="alert">
          {errorText(save.error)}
        </p>
      ) : null}
      {/* keys: buttons of their own, else Save would turn into Add leg and keep the focus */}
      {editor.legs ? (
        <p key="editing" className="legs-actions">
          <button type="button" className="button-primary" disabled={save.isPending} onClick={() => save.mutate(editor.choices(), { onSuccess: close })}>
            {t('trip.save')}
          </button>
          <button type="button" className="button-quiet" onClick={close}>
            {t('common.cancel')}
          </button>
        </p>
      ) : (
        <p key="reading" className="legs-actions">
          <button type="button" className={legs.length ? 'button-secondary' : 'button-primary'} onClick={() => setOpen('pick')}>
            <Icon name="plus" size={18} />
            {t('legs.add')}
          </button>
          {ahead.length ? (
            <button
              type="button"
              className="button-quiet"
              autoFocus={edited}
              onClick={() => {
                setEdited(true)
                onHover(null)
                editor.start(behind, ahead)
              }}
            >
              {t('legs.edit')}
            </button>
          ) : null}
        </p>
      )}
      {open === 'pick' ? (
        <LegPicker
          boatId={boat.id}
          after={legs[legs.length - 1]?.to ?? null}
          busy={save.isPending}
          error={save.error}
          onPick={add}
          onImport={() => setOpen('import')}
          onClose={close}
        />
      ) : null}
      {open === 'import' ? (
        // back to the picker: what was imported comes first where it fits
        <ImportRoutes boatId={boat.id} onClose={() => setOpen('pick')} onDone={() => setOpen('pick')} />
      ) : null}
    </section>
  )
}

/**
 * The leg being sailed: how far still and when the boat arrives, as on the dashboard, once its end is the destination;
 * until then the button that makes it the destination. The best departure would come too late.
 */
function ToGo({ boatId, leg }: { boatId: string; leg: TripLeg }) {
  const { data: d, dataUpdatedAt } = useDestination(boatId)
  if (d === undefined) return null
  if (!d || d.distance === null || !sameHarbour(d, leg.to)) return <SetAsDestination boatId={boatId} routeId={leg.routeId} only={leg.reverse} />
  return (
    <p className="leg-to-go">
      <strong>{formatDistance(d.distance)}</strong> {t('destination.toGo')}
      {d.eta ? ` · ${t('destination.eta', { time: formatEta(d.eta, new Date(dataUpdatedAt)) })}` : null}
    </p>
  )
}
