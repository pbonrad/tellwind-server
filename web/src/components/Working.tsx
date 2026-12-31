import type { ReactNode } from 'react'

/** Something is being looked up: a turning ring and what for (owner, 2026-12-31: a grey line alone was not seen). */
export function Working({ children }: { children: ReactNode }) {
  return (
    <p className="working" role="status">
      <span className="spinner" aria-hidden="true" />
      <span>{children}</span>
    </p>
  )
}
