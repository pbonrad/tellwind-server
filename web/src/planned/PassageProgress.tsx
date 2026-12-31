import { useEffect, useState } from 'react'
import { t } from '../i18n/index.ts'
import type { SearchProgress } from './queries.ts'

/** Where the parts end on the line from start to end; the rest of it is for the smoothing and the depths. */
const PARTS_END = 0.88
const SMOOTH_END = 0.95

/** How far along the line the boat is (0..1), and the marks on it. Only what the server has done, never made up; null: nothing to count. */
export function sailedOf({ leg, legs, now }: SearchProgress): { sailed: number; marks: { at: number; done: boolean }[] } | null {
  const within = !now || now.step === 'search' || now.step === 'plan' ? 0 : now.step === 'parts' ? (now.done / now.of) * PARTS_END : now.step === 'smoothing' ? PARTS_END + (now.done / now.of) * (SMOOTH_END - PARTS_END) : SMOOTH_END
  // by way of points to pass: a mark for each of them
  if (legs > 1) return { sailed: (leg + within) / legs, marks: marks(legs, leg, 1) }
  if (!now || now.step === 'search') return null
  return { sailed: within, marks: now.step === 'plan' ? [] : now.step === 'parts' ? marks(now.of, now.done, PARTS_END) : [] }
}

const marks = (of: number, done: number, end: number) => Array.from({ length: of - 1 }, (_, k) => ({ at: ((k + 1) / of) * end, done: k < done }))

/** "the English Channel", but "Dublin Bay" and "Saint George's Channel". */
const withArticle = (sea: string) => (/^Lake |['’]s |[^ ] (Bay|Sound|Inlet)$/.test(sea) ? sea : `the ${sea}`)

/** What is being done, and where; how much of it is done the boat shows (owner, 2026-12-31). */
export function progressText({ now }: SearchProgress): string {
  if (!now || now.step === 'search') return t('suggest.working')
  if (now.step === 'parts' && now.place) return t('suggest.progress.place', { place: withArticle(now.place) })
  return t(`suggest.progress.${now.step}`)
}

/** The time so far, every second: it moves on even while one part takes long. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [since])
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  return (
    <span className="working-time" aria-hidden="true">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  )
}

const [FROM, TO, MIDDLE, WAVE] = [10, 210, 32, 6]
const xOf = (f: number) => FROM + f * (TO - FROM)
const yOf = (f: number) => MIDDLE - WAVE * Math.sin(f * 2 * Math.PI)
const LINE = Array.from({ length: 51 }, (_, i) => `${i ? 'L' : 'M'}${xOf(i / 50).toFixed(1)} ${yOf(i / 50).toFixed(1)}`).join('')

/** The passage being worked out (owner's choice of three, 2026-12-31): a boat from start to end, a mark for each part. One search has nothing to count: the boat sails across again and again. */
export function PassageLine({ progress }: { progress: SearchProgress }) {
  const known = sailedOf(progress)
  return (
    <svg className="passage-line" viewBox="0 0 220 48" aria-hidden="true">
      <path className="passage-ahead" d={LINE} />
      {known ? <path className="passage-sailed" d={LINE} pathLength={1} style={{ strokeDasharray: `${known.sailed} 2` }} /> : null}
      {known?.marks.map(({ at, done }) => <circle key={at} className="passage-mark" data-done={done || undefined} cx={xOf(at)} cy={yOf(at)} r="4" />)}
      <circle className="passage-start" cx={FROM} cy={MIDDLE} r="6" />
      <circle className="passage-end" cx={TO} cy={MIDDLE} r="6" />
      <g className={known ? 'passage-boat' : 'passage-boat passage-boat-across'} style={known ? { transform: `translate(${xOf(known.sailed)}px, ${yOf(known.sailed)}px)` } : undefined}>
        <g className="passage-wave">
          <g className="passage-bob">
            <path className="passage-sail" d="M-1-25V-7H-11Z" />
            <path className="passage-sail passage-jib" d="M2-21Q10-14 9-7H2Z" />
            <path className="passage-hull" d="M-13-4H13L8 4H-8Z" />
          </g>
        </g>
      </g>
    </svg>
  )
}
