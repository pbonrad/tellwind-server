import { useState, type ReactNode } from 'react'
import { t } from '../i18n/index.ts'

/** One line, and the rest behind "Details" (owner, 2026-12-27: too much text to take in). */
export function OnRequest({ children, details, className = '' }: { children?: ReactNode; details: string[]; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`muted ${className}`}>
      {children}{' '}
      {details.length ? (
        <button type="button" className="link-button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t(open ? 'common.less' : 'common.details')}
        </button>
      ) : null}
      {open ? (
        <ul className="on-request">
          {details.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
