import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBlocker, useNavigate } from 'react-router'
import { isApiError } from '../api/client.ts'
import type { OnTheWay as OnTheWayData, PlannedRoute, Position, RouteDepth, UserBoat } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDistance, formatLocale } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import type { LineEditorOptions } from '../map/LineEditor.tsx'
import { badStretches, OnTheWay, WayDetails, wayMarkers, WayWarning } from '../map/OnTheWay.tsx'
import type { WayMarkersOptions } from '../map/WayMarkers.tsx'
import { errorText } from '../pages/misc.tsx'
import {
  append,
  cleaned,
  fewerPoints,
  insertAfter,
  lengthOf,
  middleAfter,
  movePoint,
  redo,
  removePoint,
  replacePoints,
  rounded,
  sameLine,
  select,
  startDrawing,
  undo,
  type Drawing,
  type Point,
} from './editLine.ts'
import { useChangeLine, useCourse, useDrawnWay, useDrawRoute, useRoutes, type DrawnWay } from './queries.ts'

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
}

const START = 'new'

/**
 * Drawing a route or changing one's line (2026-12-24, owner's decisions): the line, its undo steps and saving, for the map
 * (`BoatMap edit`) and the panel or bars beside it. `route` null with `fresh`: a new one; null without: not drawing.
 * The route is taken as it was when drawing began: the page keeps loading it, and the server refuses an outdated change.
 */
export function useRouteEditor(boat: UserBoat, route: PlannedRoute | null, onDone: () => void, fresh?: { boat: Position | null }): RouteEditor | null {
  const key = route?.id ?? (fresh ? START : null)
  const [state, setState] = useState<{ key: string; route: PlannedRoute | null; from: Point[]; drawing: Drawing } | null>(null)
  if ((state?.key ?? null) !== key) {
    const drawing = startDrawing(route?.geometry.coordinates)
    setState(key === null ? null : { key, route, from: drawing.points, drawing })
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
  const map = useMemo(
    () => ({
      points: drawing?.points ?? [],
      selected: drawing?.selected ?? null,
      snapTo,
      full,
      onAppend: (at: Point) => change((d) => append(d, at)),
      onInsert: (i: number, at: Point) => change((d) => insertAfter(d, i, at)),
      onMove: (i: number, to: Point) => change((d) => movePoint(d, i, to)),
      onNudge: (i: number, to: Point) => change((d) => movePoint(d, i, to, true)),
      onSelect: (i: number | null) => change((d) => select(d, i)),
      onRemove: (i: number) => change((d) => removePoint(d, i)),
    }),
    [drawing, snapTo, full, change],
  )
  useEffect(() => {
    left.current = false
  }, [key])
  const line = useMemo(() => cleaned(drawing?.points ?? []), [drawing?.points])
  const from = useMemo(() => cleaned(state?.from ?? []), [state?.from])
  const dirty = !sameLine(line, from)
  const drawnWay = useDrawnWay(boat.id, line, dirty)
  const [highlighted, setHighlighted] = useState<string | null>(null)
  const [opened, setOpened] = useState<string | null>(null)
  const { way } = drawnWay
  const items = useMemo(() => (way ? wayMarkers(way) : []), [way])
  // on the line as it was: gone while it changes
  const shoals = useMemo(() => (drawnWay.stale ? null : badStretches(way)), [drawnWay.stale, way])
  if (!state || !drawing || state.key !== key) return null

  const coordinates = line
  const failed = changeLine.error ?? draw.error
  const saveNew = () => {
    changeLine.reset()
    draw.mutate(
      { coordinates, ...(state.route ? { copyOf: state.route.id } : {}) },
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
        { coordinates, updatedAt: state.route.updatedAt },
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

const hintOf = ({ drawing: { points, selected }, route }: RouteEditor): string =>
  selected !== null ? t('editor.selected', { number: String(selected + 1) }) : points.length === 0 ? t('editor.start') : route ? t('editor.change') : t('editor.next')

function Tools({ editor }: { editor: RouteEditor }) {
  const { drawing: d, change, boat } = editor
  const fewer = useMemo(() => fewerPoints(d.points), [d.points])
  return (
    <>
      <div className="editor-tools" role="group" aria-label={t('editor.tools')}>
        <button type="button" className="button-secondary" disabled={!d.past.length} onClick={() => change(undo)}>
          <Icon name="undo" size={18} />
          {t('editor.undo')}
        </button>
        <button type="button" className="button-secondary" disabled={!d.future.length} onClick={() => change(redo)}>
          <Icon name="redo" size={18} />
          {t('editor.redo')}
        </button>
      </div>
      {boat && !d.points.length ? (
        <button type="button" className="button-secondary editor-wide" onClick={() => change((x) => append(x, [boat.longitude, boat.latitude]))}>
          <Icon name="boat" size={18} />
          {t('editor.fromBoat')}
        </button>
      ) : null}
      {fewer ? (
        <div className="editor-fewer">
          <button type="button" className="button-secondary" onClick={() => change((x) => replacePoints(x, fewer.points))}>
            {t('editor.fewer')}
          </button>
          <span className="muted">{t('editor.fewerHint', { before: d.points.length.toLocaleString(formatLocale()), after: String(fewer.points.length), metres: String(Math.max(1, Math.ceil(fewer.deviation))) })}</span>
        </div>
      ) : null}
    </>
  )
}

/** Distance and number of points; said aloud as they change. */
function Totals({ editor }: { editor: RouteEditor }) {
  const { points } = editor.drawing
  if (!points.length) return null
  return (
    <p className="editor-totals" role="status">
      <strong>{formatDistance(lengthOf(points))}</strong> · {tn('editor.points', points.length)}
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

/** "Crosses land for 0.5 nm · 3 bridges, 1 too low · 1 lock · too shallow for 1.2 nm"; borders only where there is neither (owner's decision: they are in the list). */
function waySummary({ bridges, locks, borders, tooLow, rocks = [], land = [], depths }: OnTheWayData): string {
  const tight = (depths?.stretches ?? []).reduce((sum, d) => (d.kind === 'tight' ? sum + d.length : sum), 0)
  const parts = [
    land.length ? t('editor.way.land', { length: formatDistance(land.reduce((sum, l) => sum + l.length, 0)) }) : null,
    depths?.tooShallow ? t('editor.way.shallow', { length: formatDistance(depths.tooShallow) }) : null,
    bridges.length ? `${tn('editor.way.bridges', bridges.length)}${tooLow ? `, ${t('editor.way.tooLow', { count: String(tooLow) })}` : ''}` : null,
    locks.length ? tn('editor.way.locks', locks.length) : null,
    tight ? t('editor.way.tight', { length: formatDistance(tight) }) : null,
    rocks.length ? tn('editor.way.rocks', rocks.reduce((sum, r) => sum + r.count, 0)) : null,
  ].filter((p) => p !== null)
  const text = parts.join(' · ')
  return text ? text[0]!.toUpperCase() + text.slice(1) : borders.length ? tn('editor.way.borders', borders.length) : t('way.depth.noDraft')
}

/**
 * Bridges, locks and borders along the line as it is drawn (owner's decisions 2026-12-24): a low bridge changes where one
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
  const found = way && (way.bridges.length + way.locks.length + way.borders.length + (way.rocks?.length ?? 0) + (way.land?.length ?? 0) + (way.depths?.stretches.length ?? 0) || way.depths?.status === 'no_draft') ? way : null
  const alert = !!found && (found.tooLow > 0 || !!found.land?.length || !!found.depths?.tooShallow)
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
  const { drawing: d, change } = editor
  if (!d.points.length || d.points.length > LISTED) return null
  return (
    <ol className="editor-points" aria-label={t('editor.pointList')}>
      {d.points.map((_, i) => {
        const number = String(i + 1)
        const middle = middleAfter(d.points, i)
        return (
          <li key={i} data-selected={d.selected === i || undefined}>
            <button type="button" className="editor-point" aria-pressed={d.selected === i} onClick={() => change((x) => select(x, x.selected === i ? null : i))}>
              {t('editor.point', { number })}
            </button>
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

/** On a computer: in the place of the page's panel. */
export function EditorPanel({ editor }: { editor: RouteEditor }) {
  return (
    <div className="dash-panel">
      <div className="tab-panel track-panel editor-panel">
        <Totals editor={editor} />
        <p className="muted editor-hint">{hintOf(editor)}</p>
        <Tools editor={editor} />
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
        <div className="editor-line">
          <Totals editor={editor} />
          <span className="muted editor-credit">{t('legs.notForNavigation')}</span>
        </div>
        <p className="muted editor-hint">{hintOf(editor)}</p>
        <Way editor={editor} short />
        <Notes editor={editor} />
        <Tools editor={editor} />
        <PointList editor={editor} />
      </div>
    </>
  )
}
