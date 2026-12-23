import { useEffect, useId, useRef, type ReactNode } from 'react'

/**
 * A modal dialog on the browser's own `<dialog>` (focus stays inside, Escape closes, the page
 * behind is inert). Open while rendered; `onClose` on Escape, backdrop click or Cancel.
 */
export function Dialog({
  title,
  children,
  onClose,
  actions,
  className,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  actions: ReactNode
  /** Extra class on the `<dialog>`, e.g. `dialog-wide` for a form. */
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId() // a dialog may open over another (the forecast's charts over a point's weather)
  useEffect(() => {
    const d = ref.current
    // the browser returns focus only when a dialog closes while still in the page; ours is
    // removed instead, so keyboard users would land at the top of the page: do it ourselves
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (d && !d.open) {
      if (typeof d.showModal === 'function') d.showModal()
      else d.setAttribute('open', '') // older browsers, jsdom: at least visible
    }
    return () => {
      d?.close?.()
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={className ? `dialog ${className}` : 'dialog'}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose() // click on the backdrop
      }}
    >
      <div className="dialog-body">
        <h2 id={titleId}>{title}</h2>
        {children}
        {actions ? <div className="dialog-actions">{actions}</div> : null}
      </div>
    </dialog>
  )
}
