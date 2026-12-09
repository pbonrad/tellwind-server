import { Fragment, useState } from 'react'
import type { BoatDetails } from '../api/schema.gen.ts'
import { formatBoatLength } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { Dialog } from './Dialog.tsx'
import { Icon } from './Icon.tsx'

/** A boat's details as a page may show them: share pages leave MMSI and call sign out (AIS tracking). */
export type BoatFacts = Omit<BoatDetails, 'mmsi' | 'callsign'> & Partial<Pick<BoatDetails, 'mmsi' | 'callsign'>>

const ROWS = ['model', 'yearBuilt', 'homePort', 'length', 'beam', 'draft', 'airHeight', 'mmsi', 'callsign'] as const
const LENGTHS = new Set<string>(['length', 'beam', 'draft', 'airHeight'])

/** "Hallberg-Rassy 31 (1985)", "Hallberg-Rassy 31", "built 1985" or null. */
export function boatSummary(d: BoatFacts): string | null {
  if (d.model) return d.yearBuilt ? t('boatInfo.modelYear', { model: d.model, year: String(d.yearBuilt) }) : d.model
  return d.yearBuilt ? t('boatInfo.built', { year: String(d.yearBuilt) }) : null
}

function rows(d: BoatFacts): Array<[(typeof ROWS)[number], string]> {
  return ROWS.flatMap((f) => {
    const v = d[f]
    if (v === null || v === undefined) return []
    return [[f, LENGTHS.has(f) ? formatBoatLength(v as number) : String(v)]]
  })
}

/**
 * Next to the boat's name, the same on the dashboard and on share pages: model and year, and an
 * info button with every detail the page may show. Nothing when nothing is known.
 */
export function BoatInfo({ name, details }: { name: string; details: BoatFacts }) {
  const [open, setOpen] = useState(false)
  const all = rows(details)
  if (!all.length) return null
  const summary = boatSummary(details)
  return (
    <span className="boat-info">
      {summary ? <span className="boat-info-summary">{summary}</span> : null}
      <button type="button" className="icon-button boat-info-button" aria-label={t('boatInfo.more', { name })} title={t('boatInfo.more', { name })} onClick={() => setOpen(true)}>
        <Icon name="info" size={18} />
      </button>
      {open ? (
        <Dialog
          title={name}
          onClose={() => setOpen(false)}
          actions={
            <button type="button" className="button-secondary" onClick={() => setOpen(false)}>
              {t('common.close')}
            </button>
          }
        >
          <dl className="boat-info-list">
            {all.map(([f, v]) => (
              <Fragment key={f}>
                <dt>{t(`details.${f}`)}</dt>
                <dd>{v}</dd>
              </Fragment>
            ))}
          </dl>
        </Dialog>
      ) : null}
    </span>
  )
}
