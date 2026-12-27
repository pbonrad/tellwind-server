import { useEffect, useMemo, useState } from 'react'
import type { RouteRatingWarning } from '../api/schema.gen.ts'
import { alertKey, mergeAlerts, SHOWN_ELSEWHERE, type MergedAlert } from './AlertsList.tsx'
import { alertsAt, alertStretch, type PassageMap } from './passage.ts'
import type { useTopicPanel } from './useTopicPanel.ts'

/**
 * A passage's alerts on its map, a route's and a track's alike: the stretches of the alert hovered (or focused), else
 * those of the tapped one, else of those the moment shown lies in; a merged alert marks each of its runs, never the gaps
 * between them. A tap also has the map show all of its stretches (`look`, 2026-12-27, owner's wish); hovering moves
 * nothing. The tapped alert stays through a fresh forecast; `chosen` (a route's departure and direction) clears it.
 */
export function useAlertMarks({
  warnings,
  passage,
  line,
  length,
  moment,
  panel,
  chosen,
}: {
  warnings: RouteRatingWarning[] | undefined
  passage: { points: Array<{ along: number }>; reverse: boolean } | null
  line: number[][]
  length: number
  /** The sample shown (hovered on the chart, the line or the table). */
  moment: { phase: string; along: number } | undefined
  panel: Pick<ReturnType<typeof useTopicPanel>, 'pickedKey' | 'pickAlert' | 'unpick'>
  chosen?: string | undefined
}) {
  const { pickedKey, pickAlert, unpick } = panel
  const [hoverRuns, setHoverRuns] = useState<RouteRatingWarning[] | null>(null)
  const [look, setLook] = useState<PassageMap['look']>(null)
  useEffect(() => setHoverRuns(null), [warnings])
  useEffect(() => unpick(), [chosen, unpick])
  // the alerts the list shows (merged)
  const listed = useMemo(() => mergeAlerts((warnings ?? []).filter((w) => !SHOWN_ELSEWHERE.has(w.kind))), [warnings])
  // those the moment shown lies in (2026-12-18, owner's wish): their rows lit, a mark on the outlined boat's badge
  const inAlerts = useMemo(() => (passage && moment ? alertsAt(passage, listed, moment) : []), [passage, listed, moment])
  const atKeys = useMemo(() => new Set(inAlerts.map((a) => alertKey(a.alert))), [inAlerts])
  const pickedRuns = useMemo(() => (pickedKey ? (listed.find((w) => alertKey(w) === pickedKey)?.runs ?? null) : null), [listed, pickedKey])
  const momentRuns = useMemo(() => (inAlerts.length ? inAlerts.flatMap((a) => a.runs) : null), [inAlerts])
  const runs = hoverRuns ?? pickedRuns ?? momentRuns
  const marked = useMemo(() => (passage && runs ? runs.flatMap((w) => alertStretch(passage, w, line, length)) : null), [passage, runs, line, length])
  const onPick = (w: MergedAlert, key: string) => {
    if (pickAlert(w, key)) {
      if (passage) setLook({ line: w.runs.flatMap((r) => alertStretch(passage, r, line, length)).flatMap((s) => s.geometry.coordinates) })
    } else if (key === pickedKey) setHoverRuns(null) // tapped off: also where the button keeps the focus
  }
  return { listed, inAlerts, atKeys, marked, look, onPick, onMark: setHoverRuns }
}
