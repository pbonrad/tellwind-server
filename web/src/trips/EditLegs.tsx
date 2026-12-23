import { useState } from 'react'
import type { TripLeg } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { choicesOf, legTitle, sameHarbour, type LegChoice } from './legs.ts'

/** A leg being moved about; `key`: where it stood, so its row keeps its buttons, and with them the focus, when it moves. */
interface Edited {
  key: number
  leg: TripLeg
  turned: boolean
}

/** As the server said while two legs still follow each other as they did; else worked out from their ends. */
const withGap = (x: Edited, before: Edited | undefined): TripLeg => ({
  ...x.leg,
  gap: !!before && (before.key === x.key - 1 && !before.turned && !x.turned ? x.leg.gap : !sameHarbour(before.leg.to, x.leg.from)),
})

/**
 * Order, direction and removal of a trip's legs, saved together. The list on the page stays as it is, only its rows get
 * buttons (`LegList actions`; owner's wish 2026-12-23: no pop-up, same layout). Buttons, no dragging: the same by
 * keyboard, mouse and touch. The legs behind the boat stay as they are. `legs` is null while nothing is edited.
 */
export function useLegEditor() {
  const [list, setList] = useState<Edited[] | null>(null)
  const [behind, setBehind] = useState<TripLeg[]>([])
  const [said, setSaid] = useState('')
  const rows = list ?? []
  const move = (i: number, by: -1 | 1) => {
    const to = i + by
    if (to < 0 || to >= rows.length) return
    const next = [...rows]
    ;[next[i], next[to]] = [next[to]!, next[i]!]
    setList(next)
    setSaid(t('legs.movedTo', { leg: legTitle(rows[i]!.leg), position: String(behind.length + to + 1) }))
  }
  const turn = (i: number) =>
    setList(rows.map((x, n) => (n === i ? { ...x, turned: !x.turned, leg: { ...x.leg, reverse: !x.leg.reverse, from: x.leg.to, to: x.leg.from } } : x)))
  const last = behind[behind.length - 1]
  const before: Edited | undefined = last && { key: behind.length - 1, leg: last, turned: false }
  return {
    legs: list?.map((x, i) => withGap(x, list[i - 1] ?? before)) ?? null,
    /** Where the leg stood before, in the whole plan. */
    keyOf: (i: number) => rows[i]?.key ?? behind.length + i,
    said,
    start: (behind: TripLeg[], ahead: TripLeg[]) => {
      setSaid('')
      setBehind(behind)
      setList(ahead.map((leg, i) => ({ key: behind.length + i, leg, turned: false })))
    },
    stop: () => setList(null),
    choices: (): LegChoice[] => choicesOf([...behind, ...rows.map((x) => x.leg)]),
    actions: (i: number) => {
      const name = legTitle(rows[i]!.leg)
      return (
        <span className="leg-edit-buttons">
          {/* aria-disabled: a disabled button would lose the focus at the end of the list */}
          <button type="button" className="icon-button leg-up" aria-disabled={i === 0} aria-label={t('legs.up', { leg: name })} title={t('legs.upShort')} onClick={() => move(i, -1)}>
            <Icon name="caret" size={18} />
          </button>
          <button type="button" className="icon-button" aria-disabled={i === rows.length - 1} aria-label={t('legs.down', { leg: name })} title={t('legs.downShort')} onClick={() => move(i, 1)}>
            <Icon name="caret" size={18} />
          </button>
          <button type="button" className="icon-button" aria-label={t('legs.turn', { leg: name })} title={t('legs.turnShort')} onClick={() => turn(i)}>
            <Icon name="swap" size={18} />
          </button>
          <button type="button" className="icon-button" aria-label={t('legs.remove', { leg: name })} title={t('legs.removeShort')} onClick={() => setList(rows.filter((_, n) => n !== i))}>
            <Icon name="trash" size={18} />
          </button>
        </span>
      )
    },
  }
}
