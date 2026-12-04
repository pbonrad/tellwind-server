import { useEffect, useId, useState, type FormEvent } from 'react'
import { isApiError } from '../api/client.ts'
import type { BoatWithStatus } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { batteryName } from '../dashboard/values.ts'
import { formatVoltage } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { useBatteries, useSetEngine } from './queries.ts'

/** The default threshold: above a resting full battery (≈ 12.8 V) and its surface charge, below charging (13.8–14.4 V). */
export const DEFAULT_THRESHOLD = 13.3
const OFF = ''

const errorText = (err: unknown) => (isApiError(err) ? err.message : err instanceof Error ? err.message : String(err))

/**
 * Engine detection (owner): a battery that only the alternator charges, usually the starter
 * battery, and a voltage above which the engine counts as running. Tracks then show what was
 * sailed and what was motored. Off until a battery is chosen.
 */
export function EngineCard({ boat }: { boat: BoatWithStatus }) {
  const batteries = useBatteries(boat.id)
  const save = useSetEngine(boat.id)
  const current = boat.engine
  const [battery, setBattery] = useState(current?.battery ?? OFF)
  const [threshold, setThreshold] = useState(String(current?.threshold ?? DEFAULT_THRESHOLD))
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    setBattery(current?.battery ?? OFF)
    setThreshold(String(current?.threshold ?? DEFAULT_THRESHOLD))
  }, [current?.battery, current?.threshold])

  const volts = Number(threshold.replace(',', '.'))
  const validThreshold = threshold.trim() !== '' && Number.isFinite(volts) && volts >= 5 && volts <= 40
  const changed = battery === OFF ? current !== null : battery !== current?.battery || volts !== current?.threshold
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!changed || (battery !== OFF && !validThreshold)) return
    setSaved(false)
    save.mutate(battery === OFF ? null : { battery, threshold: volts }, { onSuccess: () => setSaved(true) })
  }

  const list = batteries.data?.batteries ?? []
  // the chosen battery stays selectable even when the newest records no longer report it
  const ids = current && !list.some((b) => b.id === current.battery) ? [...list.map((b) => b.id), current.battery] : list.map((b) => b.id)
  const voltageOf = (id: string) => list.find((b) => b.id === id)?.voltage ?? null

  const headingId = useId()
  const batteryId = useId()
  const thresholdId = useId()
  const hintId = useId()
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('engine.title')}</h2>
      <p className="muted">{t('engine.text')}</p>
      {batteries.isSuccess && ids.length === 0 ? <p>{t('engine.noBatteries')}</p> : null}
      <form onSubmit={submit}>
        <div className="settings-engine-fields">
          <div className="field">
            <label htmlFor={batteryId}>{t('engine.battery')}</label>
            <select
              id={batteryId}
              value={battery}
              disabled={batteries.isPending}
              onChange={(e) => {
                setBattery(e.target.value)
                setSaved(false)
              }}
            >
              <option value={OFF}>{t('engine.off')}</option>
              {ids.map((id) => {
                const v = voltageOf(id)
                return (
                  <option key={id} value={id}>
                    {v === null ? batteryName(id) : t('engine.batteryNow', { name: batteryName(id), voltage: formatVoltage(v) })}
                  </option>
                )
              })}
            </select>
          </div>
          <div className="field">
            <label htmlFor={thresholdId}>{t('engine.threshold')}</label>
            <div className="settings-unit-input">
              <input
                id={thresholdId}
                type="number"
                inputMode="decimal"
                step={0.1}
                min={5}
                max={40}
                required
                value={threshold}
                disabled={battery === OFF}
                aria-describedby={hintId}
                onChange={(e) => {
                  setThreshold(e.target.value)
                  setSaved(false)
                }}
              />
              <span aria-hidden="true">V</span>
            </div>
          </div>
        </div>
        <p id={hintId} className="muted settings-hint">
          {t('engine.hint')}
        </p>
        {save.isError ? (
          <p className="form-error" role="alert">
            {t('settings.saveFailed', { message: errorText(save.error) })}
          </p>
        ) : null}
        <div className="form-actions">
          <button type="submit" className="button-secondary" disabled={!changed || save.isPending || (battery !== OFF && !validThreshold)}>
            {t('settings.save')}
          </button>
          <p className="settings-saved" role="status">
            {saved ? (
              <>
                <Icon name="check" size={16} /> {t('settings.saved')}
              </>
            ) : null}
          </p>
        </div>
      </form>
    </section>
  )
}
