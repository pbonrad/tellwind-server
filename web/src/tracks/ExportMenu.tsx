import { useEffect, useId, useRef, useState } from 'react'
import { urlFor } from '../api/client.ts'
import { Icon } from '../components/Icon.tsx'
import { t, type MessageKey } from '../i18n/index.ts'
import { browserTimeZone } from './queries.ts'

const FORMATS: Array<{ format: 'gpx' | 'csv' | 'txt' | 'json'; label: MessageKey; hint: MessageKey }> = [
  { format: 'gpx', label: 'export.gpx', hint: 'export.gpxHint' },
  { format: 'csv', label: 'export.csv', hint: 'export.csvHint' },
  { format: 'txt', label: 'export.txt', hint: 'export.txtHint' },
  { format: 'json', label: 'export.json', hint: 'export.jsonHint' },
]

/** What to export: tracks by id, a whole trip (its tracks, and its title in the file), or every track of the boat. */
export type ExportTarget = { trackIds: string[] } | { tripId: string } | { all: true }

/** Download link in a format (the server sends the file as an attachment). */
export const exportUrl = (boatId: string, target: ExportTarget, format: string) =>
  urlFor('exportTracks', {
    params: { boatId },
    query: {
      format: format as 'gpx',
      ...('all' in target ? { all: 'true' as const } : 'tripId' in target ? { trip: target.tripId } : { tracks: target.trackIds.join(',') }),
      tz: browserTimeZone(),
    },
  })

/** "Export" button (or `label`) with the four formats; each is a plain download link. */
export function ExportMenu({
  boatId,
  disabled = false,
  label = t('export.button'),
  ...target
}: { boatId: string; disabled?: boolean; label?: string } & ExportTarget) {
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
    <div className="menu" ref={root}>
      <button
        type="button"
        className="button-secondary"
        aria-expanded={open}
        aria-controls={id}
        title={label}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="download" size={18} />
        <span className="button-label">{label}</span>
      </button>
      {open ? (
        <div className="menu-popover" id={id} role="group" aria-label={label}>
          {FORMATS.map((f) => (
            <a key={f.format} href={exportUrl(boatId, target, f.format)} download onClick={() => setOpen(false)}>
              <span className="menu-option">{t(f.label)}</span>
              <span className="menu-hint">{t(f.format === 'json' && 'all' in target ? 'export.jsonBackupHint' : f.hint)}</span>
            </a>
          ))}
        </div>
      ) : null}
    </div>
  )
}
