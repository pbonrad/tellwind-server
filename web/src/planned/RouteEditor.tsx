import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useBlocker, useNavigate } from 'react-router'
import { isApiError } from '../api/client.ts'
import type { OnTheWay as OnTheWayData, PlannedRoute, Position, PassedBridge, RouteDepth, RouteSuggestion, SuggestedRoute, SuggestionBlocker, UserBoat } from '../api/schema.gen.ts'
import { useSession } from '../app/session.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatBoatLength, formatDepth, formatDistance, formatDuration } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import type { LineEditorOptions } from '../map/LineEditor.tsx'
import { badStretches, closureText, OnTheWay, WayDetails, wayMarkers, WayWarning } from '../map/OnTheWay.tsx'
import type { WayMarkersOptions } from '../map/WayMarkers.tsx'
import { errorText } from '../pages/misc.tsx'
import {
  append,
  cleaned,
  fixedPoints,
  insertAfter,
  lengthOf,
  middleAfter,
  MOST_THROUGH,
  movedOf,
  movePoint,
  redo,
  removePoint,
  replacePoints,
  reroute,
  rounded,
  sameLine,
  select,
  startDrawing,
  swapPoints,
  throughOf,
  undo,
  type Drawing,
  type Point,
} from './editLine.ts'
import { useChangeLine, useCourse, useDrawnWay, useDrawRoute, useRoutes, useSuggestRoute, type DrawnWay } from './queries.ts'

/** Phones and tablets: the map fills the screen while drawing (owner's decision 2026-12-24). */
const FULL = '(max-width: 899px), (pointer: coarse)'

/** More rows than this only make the page slow. */
const LISTED = 300

function useFull(): boolean {
  const [full, setFull] = useState(() => window.matchMedia(FULL).matches)
  useEffect(() => {
    const query = window.matchMedia(FULL)
    const update = () => setFull(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return full
}

export interface RouteEditor {
  /** The route being changed; null: a new one. */
  route: PlannedRoute | null
  drawing: Drawing
  /** For `BoatMap edit`. */
  map: LineEditorOptions & { full: boolean }
  dirty: boolean
  /** Two different points at least. */
  complete: boolean
  saving: boolean
  error: string | null
  /** The boat's instruments follow the route: they keep its old line. */
  followed: boolean
  change: (to: (d: Drawing) => Drawing) => void
  save: () => void
  saveNew: () => void
  /** Leaves without saving; `LeaveGuard` asks when something was drawn. */
  cancel: () => void
  /** Whether leaving needs a question: not while saving moves on by itself. */
  asks: () => boolean
  boat: Position | null
  /** What the line passes (owner's decisions 2026-12-24): bridges, locks and borders, for the panel … */
  way: DrawnWay & { airHeight: number | null; owner: boolean; highlighted: string | null; onHighlight: (id: string | null) => void; onOpen: (id: string | null) => void }
  /** Where the line is tight, too shallow or on land, for the map; null while it is not known for the line as it is. */
  shoals: Pick<RouteDepth, 'kind' | 'line'>[] | null
  /** … and the map (`BoatMap way`). */
  wayMap: WayMarkersOptions | null
  suggest: Suggest | null
  /** Manual or automatic, for a new route; null: nothing to choose. `found`: the line is a suggested one. */
  how: { value: How; found: boolean; choose: (how: How) => void; noDraft: boolean; owner: boolean } | null
}

/** Suggested routes (0.33): offered for a line of two points and for one that is there, null when switched off on the server or with nothing to say. */
interface Suggest {
  /** The button's state; `draft`: the boat's is missing. */
  state: 'offer' | 'draft' | 'working' | 'failed' | 'none' | 'found'
  answer: RouteSuggestion | null
  /** For a line that is there already; `same`: the suggestion is its line. */
  again: boolean
  /** Only the way beside one point ("Route through here") was worked out, or could not be. */
  part: boolean
  /** How far a point to pass was moved (m). */
  movedThrough: number
  same: boolean
  /** The one drawn. */
  chosen: number
  owner: boolean
  ask: () => void
  stop: () => void
  choose: (index: number) => void
}

/** The last answer, for the line asked about. */
interface Suggestion {
  asked: Point[]
  part: boolean
  movedThrough: number
  answer: RouteSuggestion
  lines: Point[][]
}

/**
 * The answers for one way after the other as one, for what is said about it: its counts, notes and blockers. Its stretches
 * keep the distances of their own part. `whole`: from the line's start and to its end.
 */
function together(answers: RouteSuggestion[], whole: [start: boolean, end: boolean]): RouteSuggestion {
  const last = answers.at(-1)!
  const routes = answers.map((a) => a.routes[0])
  const parts = routes.filter((r) => r !== undefined)
  const all = parts.length === answers.length ? parts : []
  const clear = all.map((r) => r.clearOfRocks)
  const passes = all.map((r) => r.passes)
  const known = passes.filter((p) => p !== null)
  // not of a part that goes the short way: that one is no longer
  const detours = answers.filter((a) => a.routes[0]?.kind !== 'short').flatMap((a) => (a.detour ? [a.detour] : []))
  return {
    ...last,
    status: all.length && answers.some((a) => a.status === 'shallow') ? 'shallow' : last.status,
    tide: answers.reduce<number | null>((most, a) => (a.tide === null ? most : Math.max(most ?? 0, a.tide)), null),
    detour: detours.length ? { longer: detours.reduce((sum, d) => sum + d.longer, 0), blockers: detours.flatMap((d) => d.blockers) } : null,
    moved: { start: whole[0] ? answers[0]!.moved.start : 0, end: whole[1] ? last.moved.end : 0 },
    routes: all.length
      ? [
          {
            kind: 'recommended',
            coordinates: all.flatMap((r) => r.coordinates),
            distance: all.reduce((sum, r) => sum + r.distance, 0),
            clearOfRocks: clear.includes(null) ? null : Math.min(...clear.map((c) => c!)),
            prohibited: all.some((r) => r.prohibited),
            seconds: all.reduce((sum, r) => sum + r.seconds, 0),
            closures: all.flatMap((r) => r.closures),
            passes:
              known.length < passes.length
                ? null
                : { canals: known.reduce((sum, p) => sum + p.canals, 0), locks: known.flatMap((p) => p.locks), bridges: known.flatMap((p) => p.bridges) },
            depths: {
              ...all[0]!.depths,
              stretches: all.flatMap((r) => r.depths.stretches),
              noDepth: all.reduce((sum, r) => sum + r.depths.noDepth, 0),
              tooShallow: all.reduce((sum, r) => sum + r.depths.tooShallow, 0),
            },
          },
        ]
      : [],
  }
}

const START = 'new'

/** A new route set point by point, or suggested between two (owner's wish 2026-12-24: chosen before the first point); remembered in this browser. */
type How = 'manual' | 'automatic'
const HOW_KEY = 'tellwind.newRoute'
/** The second point may still be dragged into place (ms). */
const SETTLE_MS = 400

function storedHow(): How {
  try {
    return localStorage.getItem(HOW_KEY) === 'automatic' ? 'automatic' : 'manual'
  } catch {
    return 'manual'
  }
}

/**
 * Drawing a route or changing one's line (2026-12-24, owner's decisions): the line, its undo steps and saving, for the map
 * (`BoatMap edit`) and the panel or bars beside it. `route` null with `fresh`: a new one; null without: not drawing.
 * `again`: a route between its ends is suggested at once (owner's wish 2026-12-25), put into the drawing to save or undo.
 * The route is taken as it was when drawing began: the page keeps loading it, and the server refuses an outdated change.
 */
export function useRouteEditor(boat: UserBoat, route: PlannedRoute | null, onDone: () => void, fresh?: { boat: Position | null }, again = false): RouteEditor | null {
  const key = route?.id ?? (fresh ? START : null)
  const [state, setState] = useState<{ key: string; route: PlannedRoute | null; from: Drawing; drawing: Drawing; suggestion: Suggestion | null; suggested: number } | null>(null)
  if ((state?.key ?? null) !== key) {
    const drawing = startDrawing(route?.geometry.coordinates, route?.through)
    setState(key === null ? null : { key, route, from: drawing, drawing, suggestion: null, suggested: 0 })
  }
  const full = useFull()
  const navigate = useNavigate()
  const left = useRef(false)
  const draw = useDrawRoute(boat.id)
  const changeLine = useChangeLine(boat.id, route?.id ?? '')
  const { data: course } = useCourse(boat.id)
  const routes = useRoutes(boat.id).data
  const home = boat.home
  const snapTo = useMemo(() => {
    const ends = [...(home ? [home] : []), ...(routes ?? []).flatMap((r) => [r.start.position, r.end.position])]
    return [...new Map(ends.map((p) => rounded([p.longitude, p.latitude])).map((p) => [p.join(), p])).values()]
  }, [home, routes])
  const change = useCallback((to: (d: Drawing) => Drawing) => setState((s) => s && { ...s, drawing: to(s.drawing) }), [])
  const drawing = state?.drawing
  const suggested = state?.suggested ?? 0
  const line = useMemo(() => cleaned(drawing?.points ?? []), [drawing?.points])
  const canSuggest = useSession().data?.suggestRoutes ?? false
  const suggestRoute = useSuggestRoute(boat.id)
  const search = useRef<AbortController | null>(null)
  const [how, setHow] = useState(storedHow)
  /** The two points last asked about without a press: back at them (Undo, Cancel) nothing is asked again. */
  const tried = useRef('')
  const suggestion = state?.suggestion ?? null
  const chosen = suggestion ? suggestion.lines.findIndex((l) => sameLine(l, line)) : -1
  // the others only as long as the line is one of them: changed by hand, it is the user's
  const others = useMemo(() => (suggestion && chosen >= 0 ? suggestion.lines.flatMap((l, index) => (index === chosen ? [] : [{ index, line: l }])) : []), [suggestion, chosen])
  const otherLines = useMemo(() => others.map((o) => o.line), [others])
  const choose = useCallback((index: number) => setState((s) => (s?.suggestion?.lines[index] ? { ...s, drawing: swapPoints(s.drawing, s.suggestion.lines[index]) } : s)), [])
  const automatic = canSuggest && !route && how === 'automatic'
  /** The way can be worked out: for a route that is there, or a new one made automatically. */
  const canWork = canSuggest && boat.details.draft !== null && (!!route || automatic)
  const working = suggestRoute.isPending && !!search.current && !search.current.signal.aborted
  const through = useMemo(() => (drawing ? throughOf(drawing) : []), [drawing])
  const moved = useMemo(() => (drawing ? movedOf(drawing) : []), [drawing])
  const selected = drawing?.selected ?? null
  const canPass = canWork && !working && (through.length < MOST_THROUGH || (selected !== null && through.includes(selected)))
  const twoOnly = automatic && boat.details.draft !== null
  const askNow = useRef<(index?: number) => void>(() => {})
  const map = useMemo(
    () => ({
      points: drawing?.points ?? [],
      selected: drawing?.selected ?? null,
      snapTo,
      full,
      // automatic has a start and an end: another tap moves the end
      onAppend: (at: Point) => change((d) => (twoOnly && d.points.length === 2 ? movePoint(d, 1, at) : append(d, at))),
      onInsert: (i: number, at: Point) => change((d) => insertAfter(d, i, at)),
      onMove: (i: number, to: Point) => change((d) => movePoint(d, i, to)),
      onNudge: (i: number, to: Point) => change((d) => movePoint(d, i, to, true)),
      onSelect: (i: number | null) => change((d) => select(d, i)),
      onRemove: (i: number) => change((d) => removePoint(d, i)),
      others: otherLines,
      suggested,
      onOther: (i: number) => others[i] && choose(others[i].index),
      through,
      moved,
      onThrough: canPass ? (i: number) => askNow.current(i) : undefined,
    }),
    [drawing, snapTo, full, change, others, otherLines, suggested, choose, twoOnly, through, moved, canPass],
  )
  useEffect(() => {
    left.current = false
    tried.current = ''
  }, [key])
  // a search is for the line it was asked for
  useEffect(() => () => search.current?.abort(), [line])
  const from = useMemo(() => cleaned(state?.from.points ?? []), [state?.from])
  const changed = !sameLine(line, from)
  // the points to pass are saved as well
  const passed = useMemo(() => through.map((i) => drawing!.points[i]!), [through, drawing])
  const passedBefore = useMemo(() => (state ? throughOf(state.from).map((i) => state.from.points[i]!) : []), [state?.from])
  const dirty = changed || !sameLine(passed, passedBefore)
  const drawnWay = useDrawnWay(boat.id, line, changed, working)
  const [highlighted, setHighlighted] = useState<string | null>(null)
  const [opened, setOpened] = useState<string | null>(null)
  const { way } = drawnWay
  const items = useMemo(() => {
    const [a, b] = [line[0], line.at(-1)]
    if (!way || !a || !b) return []
    const at = ([longitude, latitude]: Point): Position => ({ latitude, longitude })
    return wayMarkers(way, { start: at(a), end: at(b) })
  }, [way, line])
  // on the line as it was: gone while it changes
  const shoals = useMemo(() => (drawnWay.stale ? null : badStretches(way)), [drawnWay.stale, way])
  /** Of a route its ends and the points to pass count, whatever lies between them; with `index` ("Route through here") only the way beside that point, by way of the points set by hand. */
  const ask = (index?: number) => {
    if (!drawing || line.length < 2) return
    const at = fixedPoints(drawing, index)
    const last = drawing.points.length - 1
    const whole: [boolean, boolean] = [at[0] === 0, at.at(-1) === last]
    const part = index !== undefined
    search.current?.abort()
    const stop = new AbortController()
    search.current = stop
    suggestRoute.mutate(
      { places: at.map((i) => drawing.points[i]!), signal: stop.signal },
      {
        onSuccess: (answers) => {
          if (stop.signal.aborted) return
          const answer = answers.length === 1 ? answers[0]! : together(answers, whole)
          const movedThrough = Math.max(0, ...answers.slice(0, -1).map((a) => a.moved.end))
          // two to choose from only between two places: with more the way is chosen already
          const ways = answers.length === 1 ? answer.routes.map((r) => [r]) : answer.routes.length ? [answers.map((a) => a.routes[0]!)] : []
          setState((s) => {
            if (!s) return s
            const drawn = ways.map((w) => reroute(s.drawing, at, w.map((r) => r.coordinates.map(rounded)), index))
            const suggestion = { asked: line, part, movedThrough, answer, lines: drawn.map((d) => d.points) }
            // beside one point the map stays where the user has it
            return { ...s, suggestion, ...(drawn[0] ? { drawing: drawn[0], suggested: s.suggested + (part ? 0 : 1) } : {}) }
          })
        },
      },
    )
  }
  askNow.current = ask
  useEffect(() => {
    const two = line.length === 2 ? line.join(' ') : ''
    if (!automatic || boat.details.draft === null || !two || tried.current === two) return
    const timer = setTimeout(() => {
      tried.current = two
      askNow.current()
    }, SETTLE_MS)
    return () => clearTimeout(timer)
  }, [automatic, boat.details.draft, line])
  const askAgain = again && canSuggest && boat.details.draft !== null && state?.key === key && !!route && !apartTooLittle(line, passed)
  const asked = useRef<string | null>(null)
  useEffect(() => {
    if (!askAgain) {
      if (!again) asked.current = null
      return
    }
    // a moment later: in development effects run twice, and the first search would be stopped
    const timer = setTimeout(() => {
      if (asked.current === key) return
      asked.current = key
      askNow.current()
    })
    return () => clearTimeout(timer)
  }, [again, askAgain, key])
  if (!state || !drawing || state.key !== key) return null

  const coordinates = line
  const failed = changeLine.error ?? draw.error
  // of a new route only what was made automatically
  const mine = !!state.route || automatic
  const asking = !!search.current && !search.current.signal.aborted
  const suggestState = (): Suggest['state'] | null => {
    if (!canSuggest) return null
    if (chosen >= 0) return 'found'
    // without a draft a new route says so below the choice
    if (!mine || line.length < 2 || (!state.route && boat.details.draft === null)) return null
    const apart = !apartTooLittle(line, passed)
    if (boat.details.draft === null) return apart ? 'draft' : null
    if (asking && suggestRoute.isPending) return 'working'
    if (asking && suggestRoute.isError) return 'failed'
    return suggestion && !suggestion.lines.length && sameLine(suggestion.asked, line) ? 'none' : apart ? 'offer' : null
  }
  const suggestNow = suggestState()
  const saveNew = () => {
    changeLine.reset()
    draw.mutate(
      { coordinates, through: passed, ...(state.route ? { copyOf: state.route.id } : {}) },
      {
        onSuccess: ({ route: saved }) => {
          left.current = true
          void navigate(`/boats/${encodeURIComponent(boat.id)}/routes/${encodeURIComponent(saved.id)}`, { replace: true })
        },
      },
    )
  }
  return {
    route: state.route,
    drawing,
    map,
    dirty,
    complete: coordinates.length >= 2,
    saving: draw.isPending || changeLine.isPending,
    error: failed && (isApiError(failed, 409) && (failed.code === 'changed' || failed.code === 'same_line') ? t(`editor.error.${failed.code}`) : isApiError(failed, 409) && failed.code === 'on_board' ? t('editor.onBoard') : errorText(failed)),
    followed: !!state.route && course?.course?.following?.routeId === state.route.id,
    change,
    save: () => {
      if (!state.route) return saveNew()
      draw.reset()
      changeLine.mutate(
        { coordinates, through: passed, updatedAt: state.route.updatedAt },
        {
          onSuccess: () => {
            left.current = true
            onDone()
          },
        },
      )
    },
    saveNew,
    cancel: onDone,
    asks: () => dirty && !left.current,
    boat: fresh?.boat ?? null,
    way: { ...drawnWay, airHeight: boat.details.airHeight, owner: boat.role === 'owner', highlighted, onHighlight: setHighlighted, onOpen: setOpened },
    shoals,
    wayMap: way && items.length ? { items, highlighted, opened, onOpen: setOpened, details: (id) => <WayDetails way={way} id={id} /> } : null,
    suggest: suggestNow && {
      state: suggestNow,
      answer: suggestion?.answer ?? null,
      again: !!state.route || line.length > 2,
      part: suggestion?.part ?? false,
      movedThrough: suggestion?.movedThrough ?? 0,
      same: !!state.route && !dirty,
      chosen,
      owner: boat.role === 'owner',
      ask: () => ask(),
      stop: () => {
        search.current?.abort()
        suggestRoute.reset()
      },
      choose,
    },
    how:
      // always there: the first point often comes before the choice (owner, 2026-12-25)
      canSuggest && !state.route
        ? {
            found: chosen >= 0,
            value: how,
            choose: (to) => {
              if (to === how) return
              setHow(to)
              // of a line drawn by hand its ends count; Undo brings it back. One with points to pass was made automatically and corrected
              if (to === 'automatic' && boat.details.draft !== null && chosen < 0 && line.length > 2 && !passed.length) change((d) => replacePoints(d, [line[0]!, line.at(-1)!]))
              search.current?.abort()
              suggestRoute.reset()
              tried.current = ''
              try {
                localStorage.setItem(HOW_KEY, to)
              } catch {
                // private mode: not remembered
              }
            },
            noDraft: boat.details.draft === null,
            owner: boat.role === 'owner',
          }
        : null,
  }
}

/** Asks before a drawing is lost: a link, Cancel, Back, and (in the browser's words) closing the page. */
export function LeaveGuard({ editor }: { editor: RouteEditor }) {
  const blocker = useBlocker(({ currentLocation: a, nextLocation: b }) => (a.pathname !== b.pathname || a.search !== b.search) && editor.asks())
  const { dirty } = editor
  useEffect(() => {
    if (!dirty) return
    const ask = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [dirty])
  if (blocker.state !== 'blocked') return null
  return (
    <Dialog
      title={t('editor.discardTitle')}
      onClose={() => blocker.reset()}
      actions={
        <>
          <button type="button" className="button-quiet" onClick={() => blocker.reset()}>
            {t('editor.keep')}
          </button>
          <button type="button" className="button-danger" onClick={() => blocker.proceed()}>
            {t('editor.discard')}
          </button>
        </>
      }
    >
      <p>{t('editor.discardText')}</p>
    </Dialog>
  )
}

/** A round trip, or two ends in one harbour: nothing to suggest between them, unless there are points to pass. */
export const apartTooLittle = (line: readonly (readonly number[])[], through: readonly (readonly number[])[] = []): boolean => {
  if (through.length) return false
  const [a, b] = [line[0], line.at(-1)]
  return line.length < 2 || lengthOf([[a![0]!, a![1]!], [b![0]!, b![1]!]]) < 200
}

const hintOf = ({ drawing: { points, selected }, route, how, map }: RouteEditor): string =>
  how?.value === 'automatic' && !how.noDraft && !how.found && points.length <= 2 && selected === null
    ? t(points.length === 0 ? 'suggest.start' : points.length === 1 ? 'suggest.end' : 'suggest.both')
    : selected !== null
      ? t(map.onThrough && selected > 0 && selected < points.length - 1 ? 'editor.selectedThrough' : 'editor.selected', { number: String(selected + 1) })
      : points.length === 0
        ? t('editor.start')
        : route
          ? t('editor.change')
          : t('editor.next')

/** Automatic needs two places: which are set, and which comes next. */
function StartAndEnd({ set }: { set: number }) {
  return (
    <ol className="editor-steps" aria-label={t('suggest.steps')}>
      {(['stepStart', 'stepEnd'] as const).map((step, i) => (
        <li key={step} data-state={i < set ? 'done' : i === set ? 'next' : 'later'} aria-current={i === set ? 'step' : undefined}>
          <span className="editor-step-mark" aria-hidden="true">
            {i < set ? <Icon name="check" size={14} /> : i + 1}
          </span>
          <span>
            <strong>{t(`suggest.${step}`)}</strong>
            <span className="muted">{t(i < set ? 'suggest.stepSet' : i === set ? 'suggest.stepTap' : 'suggest.stepLater')}</span>
          </span>
        </li>
      ))}
    </ol>
  )
}

/** "Manual | Automatic" above a new route. */
function HowToCreate({ editor }: { editor: RouteEditor }) {
  const { how } = editor
  if (!how) return null
  return (
    <div className="editor-how">
      <div className="segmented" role="group" aria-label={t('suggest.how')}>
        {(['manual', 'automatic'] as const).map((h) => (
          <button key={h} type="button" aria-pressed={how.value === h} onClick={() => how.choose(h)}>
            {t(`suggest.${h}`)}
          </button>
        ))}
      </div>
      {how.value === 'automatic' && how.noDraft ? (
        <p className="muted editor-hint">
          {t('suggest.noDraft')} {how.owner ? <Link to="/settings">{t('way.setAirHeight')}</Link> : t('way.depth.askOwner')}
        </p>
      ) : how.value === 'automatic' && !how.found && editor.drawing.points.length <= 2 ? (
        <StartAndEnd set={editor.drawing.points.length} />
      ) : null}
    </div>
  )
}

/** One line (owner, 2026-12-25: the buttons took too much room): how long the route is, and Undo, Redo and "Calculate again" as icons. */
function Head({ editor, credit = false }: { editor: RouteEditor; credit?: boolean }) {
  const { drawing: d, change } = editor
  return (
    <div className="editor-head">
      <div className="editor-line">
        <Totals editor={editor} />
        {credit ? <span className="muted editor-credit">{t('legs.notForNavigation')}</span> : null}
      </div>
      <div className="editor-tools" role="group" aria-label={t('editor.tools')}>
        <button type="button" className="icon-button" disabled={!d.past.length} onClick={() => change(undo)} aria-label={t('editor.undo')} title={t('editor.undo')}>
          <Icon name="undo" size={20} />
        </button>
        <button type="button" className="icon-button" disabled={!d.future.length} onClick={() => change(redo)} aria-label={t('editor.redo')} title={t('editor.redo')}>
          <Icon name="redo" size={20} />
        </button>
        <Again editor={editor} />
      </div>
    </div>
  )
}

function StartFromBoat({ editor }: { editor: RouteEditor }) {
  const { drawing: d, change, boat } = editor
  if (!boat || d.points.length) return null
  return (
    <button type="button" className="button-secondary editor-wide" onClick={() => change((x) => append(x, [boat.longitude, boat.latitude]))}>
      <Icon name="boat" size={18} />
      {t('editor.fromBoat')}
    </button>
  )
}

/** "2 locks", "6 bridges": what a suggested route asks for on the way (0.34). */
function passesText({ passes }: SuggestedRoute): string[] {
  if (!passes) return []
  const count = (verdict: PassedBridge['verdict']) => passes.bridges.filter((b) => b.verdict === verdict).length
  return [
    passes.locks.length ? tn('suggest.locks', passes.locks.length) : null,
    count('mustOpen') ? tn('suggest.opening', count('mustOpen')) : null,
    count('unknown') ? tn('suggest.heightUnknown', count('unknown')) : null,
  ].filter((p) => p !== null)
}

/** What closes the way: the bridges too low, else the locks. */
function blockedText(blockers: RouteSuggestion['blockers'], airHeight: number | null): string {
  const bridges = blockers.filter((b) => b.kind === 'bridge')
  if (!bridges.length) return t('suggest.lockCloses', { names: blockers.map((b) => b.name ?? t('way.unnamedLock')).join(', ') })
  return tn('suggest.blocked', bridges.length, { names: bridgeNames(bridges), height: formatBoatLength(airHeight) })
}

/** "Dorpsbrug out of service": since when and until when is in "On the way". */
const closedText = ({ name, kind, closure }: SuggestionBlocker) => t(`suggest.out.${closure!.effect}`, { name: name ?? t(kind === 'lock' ? 'way.unnamedLock' : 'suggest.aBridge') })

/** "15.6 nm longer: Dorpsbrug (9.16 m) is too low" */
function detourText({ longer, blockers }: NonNullable<RouteSuggestion['detour']>): string {
  const [bridges, locks] = [blockers.filter((b) => b.kind === 'bridge'), blockers.filter((b) => b.kind === 'lock')]
  const names = [bridges.length ? bridgeNames(bridges) : null, ...locks.map((b) => b.name ?? t('way.unnamedLock'))].filter((n) => n !== null).join(', ')
  const why = blockers.every((b) => b.closure)
    ? blockers.map(closedText).join(', ')
    : blockers.some((b) => b.closure) || (bridges.length && locks.length)
      ? t('suggest.closedForBoat', { names })
      : bridges.length
        ? tn('suggest.tooLow', bridges.length, { names })
        : t('suggest.lockClosed', { names })
  return t('suggest.longer', { distance: formatDistance(longer), why })
}

/** "2 h 30 min": to ten minutes, for it is no better than that. */
const timeText = (seconds: number) => formatDuration(seconds < 3600 ? Math.max(300, Math.round(seconds / 300) * 300) : Math.round(seconds / 600) * 600)

/** Bridges by name, the first few. */
function bridgeNames(bridges: Pick<PassedBridge, 'name' | 'clearance'>[]): string {
  const names = bridges.slice(0, MOST_NAMED).map((b) => {
    const name = b.name ?? t('suggest.aBridge')
    return b.clearance === null ? name : t('suggest.bridgeNamed', { name, clearance: formatBoatLength(b.clearance) })
  })
  const more = bridges.length - names.length
  return more ? t('suggest.andMore', { names: names.join(', '), count: String(more) }) : names.join(', ')
}
const MOST_NAMED = 3

/** "46.2 nm · entry prohibited · 2 locks · too shallow for 0.3 nm · tight for 1.1 nm" */
function suggestedText(route: SuggestedRoute): string {
  const { coordinates, depths, clearOfRocks, prohibited } = route
  const tight = depths.stretches.reduce((sum, d) => (d.kind === 'tight' ? sum + d.length : sum), 0)
  return [
    formatDistance(lengthOf(coordinates as Point[])), // as the total above, not the server's by a hair
    prohibited ? t('suggest.withProhibited') : null,
    clearOfRocks === 0 ? t('suggest.withRocks') : null,
    ...passesText(route),
    depths.tooShallow ? t('editor.way.shallow', { length: formatDistance(depths.tooShallow) }) : null,
    tight ? t('editor.way.tight', { length: formatDistance(tight) }) : null,
  ]
    .filter((p) => p !== null)
    .join(' · ')
}

/** What on a route is out of service now, a line each. */
const Closures = ({ route }: { route: SuggestedRoute }) =>
  route.closures.map((c, i) => (
    <span key={i} className="route-closed">
      {closedText(c)}
    </span>
  ))

/** An end moved less than this (m) is the grid's rounding, not worth a word; from the second on it is said at once, not only under "Details". */
const MOVED_FROM_M = 100
const MOVED_FAR_M = 926
/** Less than this in canals (m) is a lock and its approach. */
const CANALS_FROM_M = 1000

/** What to know about any suggestion, in one line; the rest on request (owner, 2026-12-27: too much text to take in). */
function SuggestionDetails({ draft, details }: { /** null: beside one point, the general notes came with the whole route. */ draft: number | null; details: string[] }) {
  const [open, setOpen] = useState(false)
  if (draft === null && !details.length) return null
  return (
    <div className="muted editor-hint">
      {draft === null ? null : t('suggest.note', { draft: formatBoatLength(draft) })}{' '}
      <button type="button" className="link-button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t(open ? 'suggest.less' : 'suggest.details')}
      </button>
      {open ? (
        <ul className="editor-details">
          {[...details, ...(draft === null ? [] : [t('suggest.keepsOff'), t('suggest.notKnown')])].map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** "Suggest a route" between two points, and what to know about the one suggested; one of two is chosen here or on the map. */
function SuggestRoute({ editor }: { editor: RouteEditor }) {
  const s = editor.suggest
  if (!s) return null
  if (s.state === 'draft') {
    return (
      <p className="muted editor-hint">
        {t('suggest.noDraft')} {s.owner ? <Link to="/settings">{t('way.setAirHeight')}</Link> : t('way.depth.askOwner')}
      </p>
    )
  }
  if (s.state === 'working') {
    return (
      <p className="editor-suggesting" role="status">
        <span className="editor-working">
          <span className="spinner" aria-hidden="true" />
          {t('suggest.working')}
        </span>
        <button type="button" className="link-button" onClick={s.stop}>
          {t('common.cancel')}
        </button>
      </p>
    )
  }
  const { answer } = s
  if (s.state !== 'found' || !answer) {
    const none = s.state === 'none' && answer && (answer.status === 'no_water' || answer.status === 'too_far' || answer.status === 'no_way') ? answer.status : null
    return (
      <>
        {/* for a route that is there already it is beside Undo and Redo (`Again`) */}
        {none || s.again ? null : (
          <button type="button" className="button-secondary editor-wide" onClick={s.ask}>
            <Icon name="routes" size={18} />
            {t('suggest.button')}
          </button>
        )}
        {none || s.state === 'failed' ? (
          <p className="editor-note" role="status">
            {answer?.blockers.length && none === 'no_way' ? blockedText(answer.blockers, answer.airHeight) : t(`suggest.${none ?? 'failed'}`)}
          </p>
        ) : null}
      </>
    )
  }
  const { routes, moved, draft, airHeight } = answer
  const route = routes[s.chosen]
  const ends = [
    { off: moved.start, text: t('suggest.movedStart', { distance: formatDistance(moved.start) }) },
    { off: moved.end, text: t('suggest.movedEnd', { distance: formatDistance(moved.end) }) },
  ]
  const unknown = route?.passes?.bridges.filter((b) => b.verdict === 'unknown') ?? []
  const notes = [
    s.same ? t('suggest.same') : null,
    answer.status !== 'shallow' ? null : answer.tide === null ? t('suggest.shallow') : t('suggest.highWater', { tide: formatDepth(answer.tide) }),
    routes.length === 1 && answer.detour ? detourText(answer.detour) : null,
    route?.prohibited ? t('suggest.prohibited') : null,
    ...ends.map((e) => (e.off >= MOVED_FAR_M ? e.text : null)),
    s.movedThrough >= MOVED_FROM_M ? t('suggest.movedThrough', { distance: formatDistance(s.movedThrough) }) : null,
    route?.clearOfRocks === 0 ? t('suggest.rocksNear') : route?.clearOfRocks === null ? t('suggest.rocksUnknown') : null,
    unknown.length ? t('suggest.checkHeight', { names: bridgeNames(unknown) }) : null,
    route?.passes === null ? t('suggest.noPasses') : null,
  ].filter((n) => n !== null)
  const details = [
    ...ends.map((e) => (e.off >= MOVED_FROM_M && e.off < MOVED_FAR_M ? e.text : null)),
    (route?.passes?.canals ?? 0) >= CANALS_FROM_M ? t('suggest.canals', { distance: formatDistance(route!.passes!.canals) }) : null,
  ].filter((n) => n !== null)
  return (
    <div className="editor-suggested">
      {routes.length > 1 ? (
        <div className="editor-choice" role="group" aria-label={t('suggest.title')}>
          {routes.map((r, i) => (
            <button key={r.kind} type="button" aria-pressed={i === s.chosen} onClick={() => s.choose(i)}>
              <strong>{t(`suggest.${r.kind}`)}</strong>
              <strong className="editor-time">{timeText(r.seconds)}</strong>
              <span>{suggestedText(r)}</span>
              <Closures route={r} />
            </button>
          ))}
        </div>
      ) : null}
      {routes.length === 1 && route?.closures.length ? (
        <p className="editor-closed">{route.kind === 'short' ? <span className="route-closed">{t('suggest.noWayRound', { closed: route.closures.map(closedText).join(', ') })}</span> : <Closures route={route} />}</p>
      ) : null}
      {notes.length ? (
        <div className="editor-note" role="status">
          {notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      ) : null}
      {/* the general notes came with the whole route; beside one point the map needs the room (phones) */}
      {airHeight === null && route?.passes && !s.part ? (
        <p className="muted editor-hint">
          {t('suggest.noAirHeight')} {s.owner ? <Link to="/settings">{t('way.setAirHeight')}</Link> : null}
        </p>
      ) : null}
      <SuggestionDetails draft={s.part ? null : draft} details={details} />
    </div>
  )
}

/** Distance and number of points, or how long a suggested route takes (of two, each button says it); said aloud as they change. */
function Totals({ editor }: { editor: RouteEditor }) {
  const { points } = editor.drawing
  if (!points.length) return null
  const s = editor.suggest
  const suggested = s?.state === 'found' && !s.part ? s.answer?.routes : undefined
  const more = !suggested ? tn('editor.points', points.length) : suggested.length === 1 ? <strong>{timeText(suggested[0]!.seconds)}</strong> : null
  return (
    <p className="editor-totals" role="status">
      <strong>{formatDistance(lengthOf(points))}</strong>
      {more ? <> · {more}</> : null}
    </p>
  )
}

/** What the owner has to know before saving, and what went wrong. */
function Notes({ editor }: { editor: RouteEditor }) {
  return (
    <>
      {editor.route && !editor.route.lineEditable ? <p className="editor-note">{t('editor.onBoard')}</p> : null}
      {editor.followed ? <p className="editor-note">{t('editor.followed')}</p> : null}
      {editor.error ? (
        <p className="form-error" role="alert">
          {editor.error}
        </p>
      ) : null}
    </>
  )
}

/** "Calculate again" for a line that is there already, beside Undo and Redo (owner's wish 2026-12-25); there but off while it would say nothing new. */
function Again({ editor }: { editor: RouteEditor }) {
  const s = editor.suggest
  if (!s?.again || s.state === 'draft') return null
  return (
    <button type="button" className="icon-button" disabled={s.state !== 'offer' && s.state !== 'failed' && !(s.part && s.state !== 'working')} onClick={s.ask} aria-label={t('suggest.again')} title={`${t('suggest.again')}: ${t('suggest.againHint')}`}>
      <Icon name="again" size={20} />
    </button>
  )
}

function SaveButtons({ editor, short = false }: { editor: RouteEditor; short?: boolean }) {
  const { route, complete, dirty, saving } = editor
  const off = !complete || !dirty || saving
  const only = !!route && !route.lineEditable
  return (
    <>
      {route ? (
        <button type="button" className={only ? 'button-primary' : 'button-secondary'} disabled={off} onClick={editor.saveNew}>
          {t(short ? 'editor.saveNewShort' : 'editor.saveNew')}
        </button>
      ) : null}
      {only ? null : (
        <button type="button" className="button-primary" disabled={off} onClick={editor.save}>
          {t('editor.save')}
        </button>
      )}
    </>
  )
}

/** "Crosses land for 0.5 nm · 3 bridges, 1 too low · 1 lock · too shallow for 1.2 nm"; the harbours or borders only where there is nothing else (owner's decision: they are in the list). */
function waySummary({ bridges, locks, borders, harbours, tooLow, rocks = [], land = [], breakwaters = [], areas = [], depths }: OnTheWayData): string {
  // one that normally stands open is none to wait at
  const counted = locks.filter((l) => !l.open).length
  const within = (entry: 'closed' | 'limited') => areas.reduce((sum, a) => (a.entry === entry ? sum + a.length : sum), 0)
  const tight = (depths?.stretches ?? []).reduce((sum, d) => (d.kind === 'tight' ? sum + d.length : sum), 0)
  const parts = [
    land.length ? t('editor.way.land', { length: formatDistance(land.reduce((sum, l) => sum + l.length, 0)) }) : null,
    breakwaters.length ? tn('editor.way.breakwaters', breakwaters.length) : null,
    within('closed') ? t('editor.way.closed', { length: formatDistance(within('closed')) }) : null,
    depths?.tooShallow ? t('editor.way.shallow', { length: formatDistance(depths.tooShallow) }) : null,
    bridges.length ? `${tn('editor.way.bridges', bridges.length)}${tooLow ? `, ${t('editor.way.tooLow', { count: String(tooLow) })}` : ''}` : null,
    counted ? tn('editor.way.locks', counted) : null,
    tight ? t('editor.way.tight', { length: formatDistance(tight) }) : null,
    within('limited') ? t('editor.way.limited', { length: formatDistance(within('limited')) }) : null,
    rocks.length ? tn('editor.way.rocks', rocks.reduce((sum, r) => sum + r.count, 0)) : null,
  ].filter((p) => p !== null)
  const text = parts.join(' · ')
  const ends = harbours.map((h) => `${h.name ?? t('way.unnamedHarbour')} (${t(h.end === 'start' ? 'way.atStart' : 'way.atEnd')})`)
  return text ? text[0]!.toUpperCase() + text.slice(1) : ends.length ? ends.join(' · ') : borders.length ? tn('editor.way.borders', borders.length) : t('way.depth.noDraft')
}

/**
 * Bridges, locks, borders and the harbours at both ends along the line as it is drawn (owner's decisions 2026-12-24): a low bridge changes where one
 * draws. Nothing where there are none, but a check that failed is said. `short` (phones): one line that opens the list.
 */
function Way({ editor, short = false }: { editor: RouteEditor; short?: boolean }) {
  const { way, stale, checking, problem, retry, airHeight, owner, highlighted, onHighlight, onOpen } = editor.way
  const [open, setOpen] = useState(false)
  if (problem) {
    return (
      <p className="editor-note" role="status">
        {t(`editor.way.${problem}`)}{' '}
        {problem === 'failed' ? (
          <button type="button" className="link-button" onClick={retry}>
            {t('error.retry')}
          </button>
        ) : null}
      </p>
    )
  }
  const found = way && (way.bridges.length + way.locks.length + way.harbours.length + way.borders.length + (way.rocks?.length ?? 0) + (way.land?.length ?? 0) + (way.breakwaters?.length ?? 0) + (way.areas?.length ?? 0) + (way.depths?.stretches.length ?? 0) || way.depths?.status === 'no_draft') ? way : null
  const alert = !!found && (found.tooLow > 0 || !!found.land?.length || !!found.breakwaters?.length || !!found.areas?.some((a) => a.entry === 'closed') || !!found.depths?.tooShallow)
  const noDepths = !stale && way?.depths?.status === 'failed'
  const list = found ? <OnTheWay way={found} airHeight={airHeight} owner={owner} highlighted={highlighted} onHighlight={onHighlight} onOpen={onOpen} subject="drawing" /> : null
  return (
    <>
      {checking ? (
        <p className="muted editor-hint" role="status">
          {t('editor.way.checking')}
        </p>
      ) : null}
      {noDepths ? (
        <p className="editor-note" role="status">
          {t('way.depth.failed')}{' '}
          <button type="button" className="link-button" onClick={retry}>
            {t('error.retry')}
          </button>
        </p>
      ) : null}
      {found ? (
        <div className="editor-way" data-stale={stale || undefined}>
          {short ? (
            <>
              <button type="button" className="editor-way-summary" data-tone={alert ? 'alert' : undefined} aria-expanded={open} onClick={() => setOpen(!open)}>
                {alert ? <Icon name="warning" size={16} /> : null}
                <span>{waySummary(found)}</span>
                <Icon name="caret" size={16} />
              </button>
              {open ? <div className="editor-way-list">{list}</div> : null}
            </>
          ) : (
            <>
              <WayWarning way={found} onShow={onOpen} />
              {list}
            </>
          )}
        </div>
      ) : null}
    </>
  )
}

/**
 * The points for keyboard and screen reader, unseen until the focus comes to them (owner's decision 2026-12-24: no list in the
 * panel, the map is where one draws; no courses either, they matter under way): select one, add one after it; the arrow
 * keys then move it and Delete removes it.
 */
function PointList({ editor }: { editor: RouteEditor }) {
  const { drawing: d, change, map } = editor
  if (!d.points.length || d.points.length > LISTED) return null
  const { through, moved, onThrough } = map
  return (
    <ol className="editor-points" aria-label={t('editor.pointList')}>
      {d.points.map((_, i) => {
        const number = String(i + 1)
        const middle = middleAfter(d.points, i)
        return (
          <li key={i} data-selected={d.selected === i || undefined}>
            <button type="button" className="editor-point" aria-pressed={d.selected === i} onClick={() => change((x) => select(x, x.selected === i ? null : i))}>
              {t(moved?.includes(i) ? 'editor.pointMoved' : through?.includes(i) ? 'editor.pointFixed' : 'editor.point', { number })}
            </button>
            {onThrough && i > 0 && middle ? (
              <button type="button" className="icon-button" aria-label={t('editor.throughNumber', { number })} title={t('editor.through')} onClick={() => onThrough(i)}>
                <Icon name="through" size={16} />
              </button>
            ) : null}
            {middle ? (
              <button type="button" className="icon-button" aria-label={t('editor.insertAfter', { number })} title={t('editor.insertAfter', { number })} onClick={() => change((x) => insertAfter(x, i, middle))}>
                <Icon name="plus" size={16} />
              </button>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}

/** Over the map while a way is looked for (owner's wish 2026-12-25); in words for a screen reader below, with Cancel. */
export function MapWorking({ editor }: { editor: RouteEditor | null }) {
  if (editor?.suggest?.state !== 'working') return null
  return (
    <div className={`map-working${editor.map.full ? ' map-working-full' : ''}`} aria-hidden="true">
      <span className="spinner" />
      {t('suggest.working')}
    </div>
  )
}

/** On a computer: in the place of the page's panel. */
export function EditorPanel({ editor }: { editor: RouteEditor }) {
  return (
    <div className="dash-panel">
      <div className="tab-panel track-panel editor-panel">
        <HowToCreate editor={editor} />
        <Head editor={editor} />
        <p className="muted editor-hint">{hintOf(editor)}</p>
        <StartFromBoat editor={editor} />
        <SuggestRoute editor={editor} />
        <Notes editor={editor} />
        <PointList editor={editor} />
        <Way editor={editor} />
        <p className="muted editor-credit">{t('editor.notForNavigation')}</p>
      </div>
      <section className="track-actions editor-actions" aria-label={t('route.actions')}>
        <button type="button" className="button-quiet" onClick={editor.cancel}>
          {t('common.cancel')}
        </button>
        <SaveButtons editor={editor} />
      </section>
    </div>
  )
}

/** The bars' heights as `--editor-top` and `--editor-bottom`: the map lies between them. */
function useBarHeight(name: '--editor-top' | '--editor-bottom') {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const root = document.documentElement
    const measure = () => root.style.setProperty(name, `${el.offsetHeight}px`)
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined
    observer?.observe(el)
    return () => {
      observer?.disconnect()
      root.style.removeProperty(name)
    }
  }, [name])
  return ref
}

/** On phones and tablets: above and below the map, which fills the rest of the screen. */
export function EditorBars({ editor }: { editor: RouteEditor }) {
  const top = useBarHeight('--editor-top')
  const bottom = useBarHeight('--editor-bottom')
  return (
    <>
      <div ref={top} className="editor-bar editor-bar-top" role="group" aria-label={t('route.actions')}>
        <button type="button" className="button-quiet" onClick={editor.cancel}>
          {t('common.cancel')}
        </button>
        <SaveButtons editor={editor} short />
      </div>
      <div ref={bottom} className="editor-bar editor-bar-bottom">
        <HowToCreate editor={editor} />
        <Head editor={editor} credit />
        {/* the suggestion's own notes need the room */}
        {editor.suggest?.state === 'found' && editor.drawing.selected === null ? null : <p className="muted editor-hint">{hintOf(editor)}</p>}
        <SuggestRoute editor={editor} />
        <Way editor={editor} short />
        <Notes editor={editor} />
        <StartFromBoat editor={editor} />
        <PointList editor={editor} />
      </div>
    </>
  )
}
