import { Fragment, useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import type { BoatDetailField, BoatDetails, BoatDetailsChange, BoatWithStatus } from '../api/schema.gen.ts'
import { isOwner } from '../app/boats.ts'
import { Dialog } from '../components/Dialog.tsx'
import { errorText } from '../pages/misc.tsx'
import { boatLengthInput, boatLengthUnit, formatBoatLength, formatSpeed, parseBoatLength, parseSpeed, speedInput, unitOf } from '../format/units.ts'
import { i18n, t } from '../i18n/index.ts'
import { formatRelative } from '../format/time.ts'
import { isApiError } from '../api/client.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { useSetHome, useUpdateBoatDetails } from './queries.ts'

type LengthField = 'length' | 'beam' | 'draft' | 'airHeight'

/** m/s: what the route weather assumes while none is set (server: DEFAULT_PLANNING_SPEED), and the server's limits. */
export const DEFAULT_PLANNING_SPEED = (5 * 1852) / 3600
const PLANNING_SPEED = { min: 0.5, max: 25 }

/** In the order shown: what the boat is, then its dimensions, then radio. */
const FIELDS: BoatDetailField[] = ['model', 'yearBuilt', 'homePort', 'length', 'beam', 'draft', 'airHeight', 'mmsi', 'callsign']
const LENGTHS: LengthField[] = ['length', 'beam', 'draft', 'airHeight']
/** The card's two groups (side by side where there is room): the boat itself, its dimensions. */
const ABOUT: BoatDetailField[] = ['model', 'yearBuilt', 'homePort', 'mmsi', 'callsign']
const isLength = (f: BoatDetailField): f is LengthField => (LENGTHS as string[]).includes(f)

function shown(field: BoatDetailField, details: BoatDetails): string | null {
  const v = details[field]
  if (v === null) return null
  return isLength(field) ? formatBoatLength(v as number) : String(v)
}

/** Signal K's value of a field the owner set differently (lengths to the cm), else undefined. */
function signalKDiffers(boat: BoatWithStatus, f: BoatDetailField): string | number | undefined {
  const theirs = (boat.signalkDetails?.values as Partial<Record<BoatDetailField, string | number>> | undefined)?.[f]
  const mine = boat.details[f]
  if (theirs === undefined || mine === null || boat.detailsFromSignalK.includes(f)) return undefined
  if (typeof theirs === 'number' && typeof mine === 'number') return Math.abs(theirs - mine) >= 0.005 ? theirs : undefined
  return String(theirs) !== String(mine) ? theirs : undefined
}

/**
 * Boat details (Settings → Boat): model, year, home harbour, dimensions, MMSI, call sign, and the
 * home harbour on a map. The card only shows; the owner changes everything in one dialog. Crew see
 * them. Values the owner left empty may come from the boat's Signal K (plugin 0.4.0 or newer),
 * marked so; the owner's own values always win.
 */
export function BoatDetailsCard({ boat }: { boat: BoatWithStatus }) {
  const [editing, setEditing] = useState(false)
  const headingId = useId()
  const owner = isOwner(boat)
  const fromSignalK = new Set(boat.detailsFromSignalK)
  const take = useUpdateBoatDetails(boat.id)
  const rows = FIELDS.map((f) => [f, shown(f, boat.details)] as const).filter(([, v]) => v !== null)
  const home = useHomePosition(boat)
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('details.title')}</h2>
      {rows.length || home || boat.planningSpeed !== null ? null : <p className="muted">{owner && boat.source === 'signalk' ? t('details.noneSignalK') : t('details.none')}</p>}
      {rows.length ? (
        <div className="details-groups">
          {[ABOUT, LENGTHS].map((group) => {
            const mine = rows.filter(([f]) => (group as BoatDetailField[]).includes(f))
            return mine.length ? (
              <dl key={group[0]} className="settings-facts details-facts">
                {mine.map(([f, v]) => (
                  <Fragment key={f}>
                    <dt>{t(`details.${f}`)}</dt>
                    <dd>
                      {v}
                      {fromSignalK.has(f) ? (
                        <span className="details-source muted" title={t('details.fromSignalKHint')}>
                          {' '}
                          · {t('details.fromSignalK')}
                        </span>
                      ) : null}
                      <SignalKValue boat={boat} field={f} owner={owner} take={(v) => take.mutate({ [f]: v })} busy={take.isPending} />
                    </dd>
                  </Fragment>
                ))}
              </dl>
            ) : null
          })}
        </div>
      ) : null}
      <dl className="settings-facts details-facts">
        <dt>{t('details.planningSpeed')}</dt>
        <dd>{boat.planningSpeed !== null ? formatSpeed(boat.planningSpeed) : t('details.planningSpeedDefault', { speed: formatSpeed(DEFAULT_PLANNING_SPEED) })}</dd>
      </dl>
      {/* the home harbour: tracks starting or ending within 300 m of it get a house */}
      {home ? (
        <div className="home-map">
          <BoatMap home={home} fitKey={`${home.latitude},${home.longitude}`} controls={false} />
        </div>
      ) : null}
      {take.isError ? (
        <p className="form-error" role="alert">
          {t('settings.saveFailed', { message: errorText(take.error) })}
        </p>
      ) : null}
      {owner ? (
        <button type="button" className="button-secondary" onClick={() => setEditing(true)}>
          {t('details.edit')}
        </button>
      ) : null}
      {editing ? <DetailsDialog boat={boat} onClose={() => setEditing(false)} /> : null}
    </section>
  )
}

/** The home harbour's position, stable while it stays the same (the map refits only on a change). */
function useHomePosition(boat: BoatWithStatus) {
  const lat = boat.home?.latitude
  const lon = boat.home?.longitude
  return useMemo(() => (lat !== undefined && lon !== undefined ? { latitude: lat, longitude: lon } : null), [lat, lon])
}

/** Under a value the owner entered: Signal K's, when it differs, with "Use this" (owner). */
function SignalKValue({ boat, field, owner, take, busy }: { boat: BoatWithStatus; field: BoatDetailField; owner: boolean; take: (v: string | number) => void; busy: boolean }) {
  const theirs = signalKDiffers(boat, field)
  if (theirs === undefined) return null
  const text = isLength(field) ? formatBoatLength(theirs as number) : String(theirs)
  return (
    <span className="details-differs muted">
      {t('details.signalKSays', { value: text })}
      {owner ? (
        <button type="button" className="link-button" onClick={() => take(theirs)} disabled={busy} aria-label={t('details.useSignalKFor', { field: t(`details.${field}`), value: text })}>
          {t('details.useSignalK')}
        </button>
      ) : null}
    </span>
  )
}

/**
 * The home harbour in the dialog (owner's decisions): its position comes from the boat (a button,
 * radius fixed at 300 m) and its name from geocoding with it. With both set the name is read-only;
 * "Remove" clears both, then a name can be typed again. Saved at once, not with the form.
 */
function HomeHarbourField({ boat, value, onChange }: { boat: BoatWithStatus; value: string; onChange: (v: string) => void }) {
  const set = useSetHome(boat.id)
  const [confirm, setConfirm] = useState(false)
  const inputId = useId()
  const hintId = useId()
  const locked = boat.home !== null && boat.details.homePort !== null
  const underWay = boat.status.state === 'sailing' || boat.status.state === 'motoring'
  // offline: the last position the boat sent (the dashboard's), after a word that it is an old one
  const offline = boat.status.state === 'offline' && boat.status.lastSeenAt !== null
  const failure = set.isError ? (isApiError(set.error, 409) ? t('home.noPosition') : t('settings.saveFailed', { message: errorText(set.error) })) : null
  return (
    <div className="field home-field">
      <label htmlFor={inputId}>{t('details.homePort')}</label>
      <input
        id={inputId}
        value={locked ? (boat.details.homePort ?? '') : value}
        onChange={(e) => onChange(e.target.value)}
        readOnly={locked}
        maxLength={100}
        autoComplete="off"
        aria-describedby={hintId}
      />
      <div className="home-actions" id={hintId}>
        {boat.home ? (
          <>
            <span className="muted">{t('home.positionSet')}</span>
            <button type="button" className="link-button" onClick={() => set.mutate(false)} disabled={set.isPending}>
              {t('home.remove')}
            </button>
          </>
        ) : confirm ? (
          <>
            <span>{offline ? t('home.offline', { when: formatRelative(boat.status.lastSeenAt, i18n.language) }) : t('home.underWay')}</span>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setConfirm(false)
                set.mutate(true)
              }}
            >
              {t('home.useAnyway')}
            </button>
            <button type="button" className="link-button" onClick={() => setConfirm(false)}>
              {t('common.cancel')}
            </button>
          </>
        ) : (
          <button type="button" className="link-button" onClick={() => (underWay || offline ? setConfirm(true) : set.mutate(true))} disabled={set.isPending}>
            {t('home.useCurrent')}
          </button>
        )}
      </div>
      {failure ? (
        <p className="form-error" role="alert">
          {failure}
        </p>
      ) : null}
    </div>
  )
}

type Form = Record<BoatDetailField, string>

/** The owner's values as form text; fields that show Signal K's value start empty (with it as placeholder). */
function initialForm(boat: BoatWithStatus): Form {
  const own = (f: BoatDetailField) => (boat.detailsFromSignalK.includes(f) ? null : boat.details[f])
  const form = {} as Form
  for (const f of FIELDS) {
    const v = own(f)
    form[f] = isLength(f) ? boatLengthInput(v as number | null) : v === null ? '' : String(v)
  }
  return form
}

function DetailsDialog({ boat, onClose }: { boat: BoatWithStatus; onClose: () => void }) {
  const update = useUpdateBoatDetails(boat.id)
  const [initial, setInitial] = useState<Form>(() => initialForm(boat))
  const [form, setForm] = useState<Form>(initial)
  // setting or removing the home harbour saves at once and changes its name: follow it
  const homeName = boat.details.homePort ?? ''
  useEffect(() => {
    setInitial((old) => ({ ...old, homePort: homeName }))
    setForm((old) => ({ ...old, homePort: homeName }))
  }, [homeName, boat.home?.setAt])
  const [problem, setProblem] = useState<string | null>(null)
  const formId = useId()
  const unit = boatLengthUnit()
  const initialSpeed = speedInput(boat.planningSpeed)
  const [speed, setSpeed] = useState(initialSpeed)

  const set = (f: BoatDetailField, v: string) => {
    setForm((old) => ({ ...old, [f]: v }))
    setProblem(null)
    update.reset()
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    // only what the owner changed: an untouched length is not converted back (30.8 ft ≠ 9.40 m)
    const changed = (f: BoatDetailField) => form[f] !== initial[f]
    const lengths: Partial<Record<LengthField, number | null>> = {}
    for (const f of LENGTHS.filter(changed)) {
      const v = parseBoatLength(form[f])
      if (v === undefined) return setProblem(t('details.notANumber', { field: t(`details.${f}`) }))
      lengths[f] = v
    }
    const body: BoatDetailsChange = { ...lengths }
    if (changed('yearBuilt')) {
      const year = form.yearBuilt.trim()
      if (year && !/^\d{4}$/.test(year)) return setProblem(t('details.badYear'))
      body.yearBuilt = year ? Number(year) : null
    }
    if (changed('mmsi')) {
      const mmsi = form.mmsi.replace(/\s/g, '')
      if (mmsi && !/^\d{9}$/.test(mmsi)) return setProblem(t('details.badMmsi'))
      body.mmsi = mmsi || null
    }
    if (changed('model')) body.model = form.model.trim() || null
    const homeLocked = boat.home !== null && boat.details.homePort !== null
    if (changed('homePort') && !homeLocked) body.homePort = form.homePort.trim() || null
    if (changed('callsign')) body.callsign = form.callsign.trim() || null
    if (speed !== initialSpeed) {
      const v = parseSpeed(speed)
      if (v === undefined || (v !== null && (v < PLANNING_SPEED.min || v > PLANNING_SPEED.max))) {
        return setProblem(t('details.badSpeed', { min: formatSpeed(PLANNING_SPEED.min), max: formatSpeed(PLANNING_SPEED.max, 0) }))
      }
      body.planningSpeed = v
    }
    if (Object.keys(body).length === 0) return onClose()
    update.mutate(body, { onSuccess: onClose })
  }

  const placeholder = (f: BoatDetailField) => (boat.detailsFromSignalK.includes(f) ? (shown(f, boat.details) ?? undefined) : undefined)
  const field = (f: BoatDetailField, opts: { label?: string; inputMode?: 'decimal' | 'numeric'; maxLength?: number; autoComplete?: string } = {}) => (
    <label className="field" key={f}>
      <span>{opts.label ?? t(`details.${f}`)}</span>
      <input
        value={form[f]}
        onChange={(e) => set(f, e.target.value)}
        inputMode={opts.inputMode}
        maxLength={opts.maxLength}
        placeholder={placeholder(f)}
        autoComplete="off"
      />
    </label>
  )
  const message = problem ?? (update.isError ? t('settings.saveFailed', { message: errorText(update.error) }) : null)

  return (
    <Dialog
      title={t('details.title')}
      className="dialog-wide"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" form={formId} className="button-primary" disabled={update.isPending}>
            {t('settings.save')}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="details-form">
        <div className="details-row">
          {field('model', { maxLength: 100 })}
          {field('yearBuilt', { inputMode: 'numeric', maxLength: 4 })}
        </div>
        <HomeHarbourField boat={boat} value={form.homePort} onChange={(v) => set('homePort', v)} />
        <div className="details-row">
          {LENGTHS.map((f) => field(f, { label: `${t(`details.${f}`)} (${unit})`, inputMode: 'decimal', maxLength: 8 }))}
        </div>
        <div className="details-row">
          {field('mmsi', { inputMode: 'numeric', maxLength: 11 })}
          {field('callsign', { maxLength: 20 })}
        </div>
        <PlanningSpeedField
          boat={boat}
          value={speed}
          onChange={(v) => {
            setSpeed(v)
            setProblem(null)
            update.reset()
          }}
        />
        {boat.detailsFromSignalK.length ? <p className="field-hint">{t('details.placeholderHint')}</p> : null}
        <p className="field-hint">{t('details.shareHint')}</p>
        {message ? (
          <p className="form-error" role="alert">
            {message}
          </p>
        ) : null}
      </form>
    </Dialog>
  )
}

/** The planning speed in the user's speed unit, with the boat's average under way as a hint (owner's wish). */
function PlanningSpeedField({ boat, value, onChange }: { boat: BoatWithStatus; value: string; onChange: (v: string) => void }) {
  const hintId = useId()
  return (
    <div className="details-row">
      <label className="field">
        <span>
          {t('details.planningSpeed')} ({unitOf('speed')})
        </span>
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          inputMode="decimal"
          maxLength={5}
          placeholder={speedInput(DEFAULT_PLANNING_SPEED)}
          autoComplete="off"
          aria-describedby={hintId}
        />
      </label>
      <p className="field-hint planning-speed-hint" id={hintId}>
        {boat.averageSpeed !== null ? (
          <>
            {t('details.averageSpeed', { speed: formatSpeed(boat.averageSpeed) })}
            <br />
          </>
        ) : null}
        {t('details.planningSpeedHint', { speed: formatSpeed(DEFAULT_PLANNING_SPEED) })}
      </p>
    </div>
  )
}
