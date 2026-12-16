import type { ReactNode, RefObject } from 'react'
import { t } from '../i18n/index.ts'
import type { Topic } from './topics.ts'

/**
 * The chosen topic's charts, its extras (a route's harbour tides) and its table, as one region (0.18; 0.18.1 out of the
 * route page, maintainer review C2). `panel` from `useTopicPanel`, which keeps its height on a topic switch.
 */
export function TopicPanel({ topic, panel, children }: { topic: Topic; panel: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  return (
    <div className="topic-panel" ref={panel} role="region" aria-label={t('topic.panel', { topic: t(`topic.${topic}`) })}>
      {children}
    </div>
  )
}
