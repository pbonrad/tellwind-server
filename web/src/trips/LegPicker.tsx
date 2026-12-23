import { useMemo, useState } from 'react'
import type { LegEnd } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { shortEndName, trackCountries } from '../dashboard/values.ts'
import { formatDistance } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { errorText, Loading } from '../pages/misc.tsx'
import { useRoutes } from '../planned/queries.ts'
import { routeMatches, routeOrigin } from '../planned/text.ts'
import { CountryFlags } from '../stats/flags.tsx'
import { SearchField } from '../tracks/TracksPage.tsx'
import { legOptions, legTitle, type LegChoice, type LegOption } from './legs.ts'

/**
 * Chooses a route for a trip, in the direction to be sailed: each route is offered both ways, those going on from where
 * the leg before ends first. Stays open while legs are added, one after the other.
 */
export function LegPicker({
  boatId,
  after,
  busy,
  error,
  onPick,
  onImport,
  onClose,
}: {
  boatId: string
  /** Where the leg before ends; null for the first leg. */
  after: LegEnd | null
  busy: boolean
  error: unknown
  onPick: (leg: LegChoice, title: string) => Promise<unknown>
  onImport: () => void
  onClose: () => void
}) {
  const routes = useRoutes(boatId)
  const [typed, setTyped] = useState('')
  const [added, setAdded] = useState<string | null>(null)
  const q = typed.trim()
  const options = useMemo(() => legOptions(routes.data ?? [], after).filter((o) => !q || routeMatches(o.route, q)), [routes.data, after, q])
  const fitting = options.filter((o) => o.fits)
  const others = options.filter((o) => !o.fits)
  const pick = (o: LegOption) => {
    const title = legTitle(o)
    onPick({ routeId: o.routeId, reverse: o.reverse }, title).then(
      () => {
        setAdded(title)
        setTyped('')
      },
      () => undefined, // shown as `error`
    )
  }
  const group = (label: string | null, list: LegOption[]) =>
    list.length ? (
      <section aria-label={label ?? t('legs.allRoutes')}>
        {label ? <h3 className="section-label">{label}</h3> : null}
        <ul className="leg-options">
          {list.map((o) => (
            <li key={`${o.routeId}-${o.reverse}`}>
              <button type="button" disabled={busy} onClick={() => pick(o)}>
                <span className="leg-name">{legTitle(o)}</span>
                <span className="leg-tags">
                  <CountryFlags codes={trackCountries({ start: o.from, end: o.to, ended: true })} />
                </span>
                <span className="leg-details muted">{[formatDistance(o.distance), routeOrigin(o.route)].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    ) : null
  return (
    <Dialog
      title={t('legs.add')}
      className="dialog-wide"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button-quiet" onClick={onImport}>
            <Icon name="imports" size={18} />
            {t('legs.import')}
          </button>
          <button type="button" className={added ? 'button-primary' : 'button-quiet'} onClick={onClose}>
            {added ? t('common.done') : t('common.cancel')}
          </button>
        </>
      }
    >
      <p className="leg-added" role="status">
        {added ? t('legs.added', { leg: added }) : ''}
      </p>
      {routes.isPending ? (
        <Loading />
      ) : routes.isError ? (
        <p className="form-error" role="alert">
          {errorText(routes.error)}
        </p>
      ) : !routes.data.length ? (
        <p>{t('legs.noRoutes')}</p>
      ) : (
        <>
          <SearchField value={typed} onChange={setTyped} label={t('routes.search')} placeholder={t('routes.searchPlaceholder')} />
          <div className="leg-picker">
            {group(after ? t('legs.from', { place: shortEndName(after) }) : null, fitting)}
            {group(fitting.length || after ? t('legs.otherRoutes') : null, others)}
            {options.length ? null : <p className="muted">{t('routes.notFound')}</p>}
          </div>
        </>
      )}
      {error ? (
        <p className="form-error" role="alert">
          {errorText(error)}
        </p>
      ) : null}
    </Dialog>
  )
}
