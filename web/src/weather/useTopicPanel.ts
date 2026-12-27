import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { RouteRatingWarning } from '../api/schema.gen.ts'
import type { TopicWeather } from './rows.ts'
import { nearestSample, noteWindows } from './timeline.ts'
import { mapAbove } from '../map/pageScroll.ts'
import { TOPICS, topicHasData, topicOfWarning, type Topic } from './topics.ts'

/** What the topic panel works on: every value (to grey out topics without data), the alerts and the timeline. */
export interface TopicSource {
  values: Array<TopicWeather | null>
  warnings: RouteRatingWarning[]
  timeline: Array<{ ts: string }>
}

/**
 * The state of a topic panel (0.18; out of the route page in 0.18.1, maintainer review C2, so a track's weather can
 * have the same in 0.19): the chosen topic (owner's decision: one at a time, wind first, not remembered; where it has
 * no data, the first that has), the moment shown (`hovered`, an index into the timeline: charts, table rows, alerts,
 * the map's boat), the tapped alert (marked until tapped again, `pickAlert`) and the hours the topic's alerts cover.
 * `source` null while there is none; a new `source` (direction, departure) lets the panel shrink again. `pinned`: the
 * controls that stay at the top while the panel scrolls (a route's departure), for `bringIntoView`.
 */
export function useTopicPanel(source: TopicSource | null, pinned?: RefObject<HTMLElement | null>) {
  const [chosen, setChosen] = useState<Topic>('wind')
  const enabled = (k: Topic) => topicHasData(source?.values ?? [], k)
  const topic = !source || enabled(chosen) ? chosen : (TOPICS.find(enabled) ?? 'wind')
  const [hovered, setHovered] = useState<number | null>(null)
  const [picked, setPicked] = useState<{ key: string; i: number | null; lasts: boolean } | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  // another topic never makes the panel shorter (owner's report: scrolled to the end, a topic with fewer charts or rows
  // shortened the page under the view and it jumped up): it keeps at least the height it had; a new source starts afresh
  const chooseTopic = (k: Topic) => {
    const el = panel.current
    if (el) el.style.minHeight = `${Math.max(el.offsetHeight, parseFloat(el.style.minHeight) || 0)}px`
    setChosen(k)
  }
  useEffect(() => {
    if (panel.current) panel.current.style.minHeight = ''
  }, [source])
  // the hours of a beat, a bar on the charts (2026-12-27); alerts mark no hours (owner's decision)
  const notes = useMemo(() => (source ? noteWindows(source.warnings, topic) : []), [source, topic])
  /**
   * A tapped alert: its topic (where it has data), its worst moment (a dark arrival's arrival) shown, the panel in view.
   * One with a stretch stays marked whatever is pointed at, until it is tapped again (2026-12-27, owner's wish); where the
   * map is above the page it comes into view instead of the panel (`BoatMap look`). True: its stretches are to be shown.
   */
  const pickAlert = (w: RouteRatingWarning, key: string): boolean => {
    if (!source) return false
    const lasts = w.kind !== 'darkArrival'
    if (lasts && picked?.key === key) {
      setPicked(null)
      setHovered(null)
      return false
    }
    const k = topicOfWarning(w.kind)
    if (k && enabled(k)) chooseTopic(k)
    const i = nearestSample(source.timeline, w.kind === 'darkArrival' ? w.to : (w.peakAt ?? w.from))
    setHovered(i)
    setPicked({ key, i, lasts })
    if (panel.current && !(lasts && mapAbove())) bringIntoView(panel.current, pinned?.current ?? null)
    return lasts
  }
  const unpick = useCallback(() => setPicked(null), [])
  return {
    topic,
    enabled,
    chooseTopic,
    hovered,
    setHovered,
    /** The tapped alert's key; a dark arrival's only while its moment shows. */
    pickedKey: picked && (picked.lasts || picked.i === hovered) ? picked.key : null,
    pickAlert,
    unpick,
    notes,
    panel,
  }
}

/**
 * The charts brought up after a tapped alert (UX review: on phones they sat far below, the tap showed nothing):
 * where their top lies in the lower part of the view, scrolled to just under the pinned controls (a route's departure).
 * The scrolling box is the page on phones, the side panel on wide screens.
 */
export function bringIntoView(el: HTMLElement, pinned: HTMLElement | null) {
  let box: HTMLElement | null = el.parentElement
  while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
  const top = box ? box.getBoundingClientRect().top : 0
  const height = box ? box.clientHeight : window.innerHeight
  const at = el.getBoundingClientRect().top - top
  if (at < height * 0.4) return
  // where the pinned controls end once stuck: their sticky offset and their height
  const style = pinned ? getComputedStyle(pinned) : null
  const under = pinned && style!.position === 'sticky' ? (parseFloat(style!.top) || 0) + pinned.offsetHeight : 0
  const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  ;(box ?? window).scrollBy({ top: at - under - 8, behavior: smooth ? 'smooth' : 'auto' })
}
