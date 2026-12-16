import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { t } from '../i18n/index.ts'
import { TOPICS, type Topic } from './topics.ts'

/**
 * The topic tabs under the overview (release 0.18): Wind · Waves · Current · Rain · Temperature · Tide, the chosen
 * one's charts below. WAI-ARIA tabs like `Tabs`, but a topic without data stays in its place, greyed out and
 * skipped by the arrow keys; the panel is not a scroll area of its own.
 */
export function TopicTabs({
  topic,
  onTopic,
  enabled,
  children,
}: {
  topic: Topic
  onTopic: (t: Topic) => void
  enabled: (t: Topic) => boolean
  children: ReactNode
}) {
  const id = useId()
  const buttons = useRef(new Map<Topic, HTMLButtonElement>())
  const usable = TOPICS.filter(enabled)

  function onKeyDown(e: KeyboardEvent) {
    const i = usable.indexOf(topic)
    const next =
      e.key === 'ArrowRight' ? usable[(i + 1) % usable.length]
      : e.key === 'ArrowLeft' ? usable[(i - 1 + usable.length) % usable.length]
      : e.key === 'Home' ? usable[0]
      : e.key === 'End' ? usable.at(-1)
      : undefined
    if (next === undefined) return
    e.preventDefault()
    onTopic(next)
    buttons.current.get(next)?.focus()
  }

  return (
    <div className="topic-tabs">
      <div className="topic-tab-list" role="tablist" aria-label={t('topic.tabs')} onKeyDown={onKeyDown}>
        {TOPICS.map((k) => {
          const active = k === topic
          const on = enabled(k)
          return (
            <button
              key={k}
              ref={(el) => {
                if (el) buttons.current.set(k, el)
                else buttons.current.delete(k)
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${k}`}
              aria-selected={active}
              aria-controls={`${id}-panel`}
              aria-disabled={!on || undefined}
              title={on ? undefined : t('topic.noData')}
              tabIndex={active ? 0 : -1}
              onClick={() => on && onTopic(k)}
            >
              {t(`topic.${k}`)}
            </button>
          )
        })}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${topic}`}>
        {children}
      </div>
    </div>
  )
}
