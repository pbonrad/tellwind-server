import { useEffect, useId, useState, type FormEvent } from 'react'
import type { BoatWithStatus } from '../api/schema.gen.ts'
import { isOwner } from '../app/boats.ts'
import { Icon } from '../components/Icon.tsx'
import { formatSpeed, parseSpeed, speedInput, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'
import { useUpdateBoatDetails } from './queries.ts'

/** m/s: what the route weather assumes while none is set (server: DEFAULT_PLANNING_SPEED), and the server's limits. */
export const DEFAULT_PLANNING_SPEED = (5 * 1852) / 3600
const PLANNING_SPEED = { min: 0.5, max: 25 }

/**
 * Route planning (release 0.16, owner's decisions): the boat's planning speed, set by the owner here only (its own
 * card, not in the details dialog: a setting, not a fact about the boat), saved like the boat's name; the boat's
 * average under way as a hint. Crew see the value. Kept in `boats.details` on the server (`PATCH …/details`).
 */
export function PlanningCard({ boat }: { boat: BoatWithStatus }) {
  const headingId = useId()
  const inputId = useId()
  const hintId = useId()
  const update = useUpdateBoatDetails(boat.id)
  const [text, setText] = useState(speedInput(boat.planningSpeed))
  const [saved, setSaved] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => setText(speedInput(boat.planningSpeed)), [boat.planningSpeed])
  const changed = text.trim() !== speedInput(boat.planningSpeed)
  const average = boat.averageSpeed !== null ? t('details.averageSpeed', { speed: formatSpeed(boat.averageSpeed) }) : null

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!changed) return
    const v = parseSpeed(text)
    if (v === undefined || (v !== null && (v < PLANNING_SPEED.min || v > PLANNING_SPEED.max))) {
      return setProblem(t('details.badSpeed', { min: formatSpeed(PLANNING_SPEED.min), max: formatSpeed(PLANNING_SPEED.max, 0) }))
    }
    setSaved(false)
    update.mutate({ planningSpeed: v }, { onSuccess: () => setSaved(true) })
  }

  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('planning.title')}</h2>
      <p className="muted">{t('planning.text', { speed: formatSpeed(DEFAULT_PLANNING_SPEED) })}</p>
      {isOwner(boat) ? (
        <form onSubmit={submit} className="planning-form">
          <div className="field">
            <label htmlFor={inputId}>
              {t('details.planningSpeed')} ({unitOf('speed')})
            </label>
            <div className="settings-inline planning-inline">
              <input
                id={inputId}
                value={text}
                onChange={(e) => {
                  setText(e.target.value)
                  setSaved(false)
                  setProblem(null)
                  update.reset()
                }}
                inputMode="decimal"
                maxLength={5}
                placeholder={speedInput(DEFAULT_PLANNING_SPEED)}
                autoComplete="off"
                aria-describedby={average ? hintId : undefined}
                aria-invalid={problem !== null}
              />
              <button type="submit" className="button-secondary" disabled={!changed || update.isPending}>
                {t('settings.save')}
              </button>
              <span className="settings-saved" role="status">
                {saved ? (
                  <>
                    <Icon name="check" size={16} /> {t('settings.saved')}
                  </>
                ) : null}
              </span>
            </div>
            {average ? (
              <p className="field-hint" id={hintId}>
                {average}
              </p>
            ) : null}
          </div>
          {problem || update.isError ? (
            <p className="form-error" role="alert">
              {problem ?? t('settings.saveFailed', { message: errorText(update.error) })}
            </p>
          ) : null}
        </form>
      ) : (
        <>
          <dl className="settings-facts">
            <dt>{t('details.planningSpeed')}</dt>
            <dd>
              {boat.planningSpeed !== null
                ? formatSpeed(boat.planningSpeed)
                : t('details.planningSpeedDefault', { speed: formatSpeed(DEFAULT_PLANNING_SPEED) })}
            </dd>
          </dl>
          {average ? <p className="field-hint">{average}</p> : null}
        </>
      )}
    </section>
  )
}
