import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { holdScroll } from './holdScroll.ts'

export interface TabSpec<K extends string> {
  key: K
  label: string
  content: () => ReactNode
}

/**
 * Tabs (WAI-ARIA tabs pattern): a tablist of buttons, arrow keys / Home / End move between them,
 * only the selected tab is in the Tab order. Only the selected panel is rendered, so hidden
 * charts don't draw at zero width; data stays in the query cache, switching is instant. A shorter
 * tab doesn't move the page (`holdScroll`).
 */
export function Tabs<K extends string>({
  tabs,
  selected,
  onSelect,
  label,
  className = '',
}: {
  tabs: Array<TabSpec<K>>
  selected: K
  onSelect: (key: K) => void
  label: string
  className?: string
}) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const buttons = useRef(new Map<K, HTMLButtonElement>())
  const current = tabs.find((t) => t.key === selected) ?? tabs[0]
  const currentKey = current?.key
  // a bar wider than a phone's screen scrolls: the selected tab is brought into view, without moving the page
  useEffect(() => {
    const button = currentKey === undefined ? undefined : buttons.current.get(currentKey)
    const bar = button?.parentElement
    if (!button || !bar || bar.scrollWidth <= bar.clientWidth) return
    const [b, l] = [button.getBoundingClientRect(), bar.getBoundingClientRect()]
    bar.scrollLeft += b.left + b.width / 2 - (l.left + l.width / 2)
  }, [currentKey])
  if (!current) return null

  const select = (key: K) => {
    if (key !== current.key) holdScroll(panel.current)
    onSelect(key)
  }

  function onKeyDown(e: KeyboardEvent) {
    const i = tabs.findIndex((t) => t.key === current!.key)
    const next =
      e.key === 'ArrowRight' ? (i + 1) % tabs.length
      : e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length
      : e.key === 'Home' ? 0
      : e.key === 'End' ? tabs.length - 1
      : undefined
    if (next === undefined) return
    e.preventDefault()
    const key = tabs[next]!.key
    select(key)
    buttons.current.get(key)?.focus()
  }

  return (
    <div className={`tabs ${className}`}>
      <div className="tab-list" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
        {tabs.map((t) => {
          const active = t.key === current.key
          return (
            <button
              key={t.key}
              ref={(el) => {
                if (el) buttons.current.set(t.key, el)
                else buttons.current.delete(t.key)
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${t.key}`}
              aria-selected={active}
              aria-controls={`${id}-panel-${t.key}`}
              tabIndex={active ? 0 : -1}
              onClick={() => select(t.key)}
            >
              {t.label}
            </button>
          )
        })}
      </div>
      {/* focusable: it scrolls on its own on desktop, so keyboard users must be able to reach it */}
      <div className="tab-panel" ref={panel} role="tabpanel" tabIndex={0} id={`${id}-panel-${current.key}`} aria-labelledby={`${id}-tab-${current.key}`}>
        {current.content()}
      </div>
    </div>
  )
}
