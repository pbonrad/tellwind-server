import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { api, isApiError } from '../api/client.ts'
import type { Session, Units } from '../api/schema.gen.ts'
import { SESSION_KEY, useSession } from '../app/session.ts'
import { Icon } from '../components/Icon.tsx'
import {
  applyUnits,
  DEFAULT_UNITS,
  formatDepth,
  formatDistance,
  formatPressure,
  formatSpeed,
  formatTemperature,
  formatWindSpeed,
  presetOf,
  UNIT_CHOICES,
  UNIT_PRESETS,
  type UnitPreset,
} from '../format/units.ts'
import { t, type MessageKey } from '../i18n/index.ts'

const KINDS = ['speed', 'wind', 'distance', 'depth', 'temperature', 'pressure'] as const
const PRESETS = Object.keys(UNIT_PRESETS) as UnitPreset[]

/**
 * Settings → Units: a ready-made set or "Custom" (one choice per kind of value). Saved at once;
 * the session holds the units, so every page uses them from then on (routes.tsx applies them).
 */
export function UnitsCard() {
  const session = useSession()
  const client = useQueryClient()
  const units = session.data?.user.units ?? DEFAULT_UNITS
  // the session's units are this page's too (routes.tsx applies them as well; this card may render first)
  applyUnits(units)
  const [custom, setCustom] = useState(() => presetOf(units) === 'custom')
  const [saved, setSaved] = useState(false)
  const save = useMutation({
    mutationFn: (body: Units) => api('setUnits', { body }),
    onSuccess: (next) => {
      client.setQueryData<Session | null>(SESSION_KEY, (s) => (s ? { ...s, user: { ...s.user, units: next } } : s))
      setSaved(true)
    },
  })
  const headingId = useId()
  const presetId = useId()
  const choose = (next: Units) => {
    setSaved(false)
    save.mutate(next)
  }
  const preset = custom ? 'custom' : presetOf(units)
  // what values look like now (example values in SI units)
  const example = [formatSpeed(2.7), formatWindSpeed(7.2), formatDistance(22_800), formatDepth(4.2), formatTemperature(291.65), formatPressure(101_300)]

  return (
    <section className="card settings-card units-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('units.title')}</h2>
      <p className="muted">{t('units.text')}</p>
      <div className="field">
        <label className="visually-hidden" htmlFor={presetId}>
          {t('units.set')}
        </label>
        <select
          id={presetId}
          value={preset}
          disabled={save.isPending}
          onChange={(e) => {
            const value = e.target.value as UnitPreset | 'custom'
            if (value === 'custom') setCustom(true)
            else {
              setCustom(false)
              choose(UNIT_PRESETS[value])
            }
          }}
        >
          {PRESETS.map((p) => (
            <option key={p} value={p}>
              {t(`units.preset.${p}` as MessageKey)}
            </option>
          ))}
          <option value="custom">{t('units.preset.custom')}</option>
        </select>
      </div>
      {preset === 'custom' ? (
        <div className="units-custom">
          {KINDS.map((kind) => (
            <UnitChoice key={kind} kind={kind} units={units} disabled={save.isPending} onChange={choose} />
          ))}
        </div>
      ) : null}
      <p className="muted units-example">{t('units.example', { values: example.join(' · ') })}</p>
      {save.isError ? (
        <p className="form-error" role="alert">
          {t('settings.saveFailed', { message: isApiError(save.error) ? save.error.message : String(save.error) })}
        </p>
      ) : null}
      <p className="settings-saved" role="status">
        {saved ? (
          <>
            <Icon name="check" size={16} /> {t('settings.saved')}
          </>
        ) : null}
      </p>
    </section>
  )
}

function UnitChoice({ kind, units, disabled, onChange }: { kind: (typeof KINDS)[number]; units: Units; disabled: boolean; onChange: (u: Units) => void }) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{t(`units.${kind}` as MessageKey)}</label>
      <select id={id} value={units[kind]} disabled={disabled} onChange={(e) => onChange({ ...units, [kind]: e.target.value })}>
        {UNIT_CHOICES[kind].map((u) => (
          <option key={u} value={u}>
            {t(`unit.${u}` as MessageKey)}
          </option>
        ))}
      </select>
    </div>
  )
}
