import { useEffect, useId, useRef, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import type { UnitPreset } from '../format/units.ts'
import { t, type MessageKey } from '../i18n/index.ts'
import { setShareUnits, SHARE_UNIT_PRESETS, useShareUnits } from './shareUnits.ts'

const NAME: Record<UnitPreset, MessageKey> = {
  nautical: 'units.short.nautical',
  nauticalImperial: 'units.short.nauticalImperial',
  metric: 'units.short.metric',
}
const HINT: Record<UnitPreset, MessageKey> = {
  nautical: 'units.hint.nautical',
  nauticalImperial: 'units.hint.nauticalImperial',
  metric: 'units.hint.metric',
}

/** Units button in the share page's top bar: the three ready-made sets, remembered in this browser. */
export function ShareUnitsMenu() {
  const preset = useShareUnits()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const id = useId()
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return (
    <div className="share-units" ref={root}>
      <button
        type="button"
        className="button-quiet share-units-button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${t('units.title')}: ${t(NAME[preset])}`}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="speed" size={16} />
        <span className="share-units-name">{t(NAME[preset])}</span>
        <Icon name="caret" size={16} />
      </button>
      {open ? (
        <div className="map-style-menu share-units-menu" id={id} role="group" aria-label={t('units.title')}>
          {SHARE_UNIT_PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={p === preset}
              onClick={() => {
                setShareUnits(p)
                setOpen(false)
              }}
            >
              <span className="map-style-option">{t(NAME[p])}</span>
              <span className="map-style-hint">{t(HINT[p])}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
