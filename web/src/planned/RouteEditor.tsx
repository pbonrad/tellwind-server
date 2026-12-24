import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBlocker, useNavigate } from 'react-router'
import { isApiError } from '../api/client.ts'
import type { PlannedRoute, Position, UserBoat } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatBearing, formatDistance, formatLocale } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import type { LineEditorOptions } from '../map/LineEditor.tsx'
import { errorText } from '../pages/misc.tsx'
import {
  append,
  cleaned,
  fewerPoints,
  insertAfter,
  legsOf,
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
import { useChangeLine, useCourse, useDrawRoute, useRoutes } from './queries.ts'

/** Phones and tablets: the map fills the screen while drawing (owner's decision 2026-12-24). */
const FULL = '(max-width: 899px), (pointer: coarse)'

/** More rows than this say nothing, and make the page slow. */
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
  if (!state || !drawing || state.key !== key) return null

  const coordinates = cleaned(drawing.points)
  const dirty = !sameLine(coordinates, cleaned(state.from))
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
        <button type="button" className="button-secondary" disabled={d.selected === null} aria-label={t('editor.remove')} onClick={() => change((x) => (x.selected === null ? x : removePoint(x, x.selected)))}>
          <Icon name="trash" size={18} />
          {t('editor.removeShort')}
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

/** The points in order with the leg to each: select one, add one after it, delete it; also the way to draw by keyboard. */
function PointList({ editor }: { editor: RouteEditor }) {
  const { drawing: d, change } = editor
  if (!d.points.length) return null
  if (d.points.length > LISTED) return <p className="muted">{t('editor.tooMany')}</p>
  const legs = legsOf(d.points)
  return (
    <ol className="editor-points" aria-label={t('editor.pointList')}>
      {d.points.map((_, i) => {
        const number = String(i + 1)
        const leg = legs[i - 1]
        const middle = middleAfter(d.points, i)
        return (
          <li key={i} data-selected={d.selected === i || undefined}>
            <button type="button" className="editor-point" aria-pressed={d.selected === i} onClick={() => change((x) => select(x, x.selected === i ? null : i))}>
              <span className="editor-point-number">{number}</span>{' '}
              {leg ? (
                <>
                  <span>{formatBearing(leg.course)}</span>{' '}
                  <span>{formatDistance(leg.distance)}</span>
                </>
              ) : (
                <span>{t('map.start')}</span>
              )}
            </button>
            {middle ? (
              <button type="button" className="icon-button" aria-label={t('editor.insertAfter', { number })} title={t('editor.insertAfter', { number })} onClick={() => change((x) => insertAfter(x, i, middle))}>
                <Icon name="plus" size={16} />
              </button>
            ) : null}
            <button type="button" className="icon-button" aria-label={t('editor.removeNumber', { number })} title={t('editor.removeNumber', { number })} onClick={() => change((x) => removePoint(x, i))}>
              <Icon name="trash" size={16} />
            </button>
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
        <Notes editor={editor} />
        <Tools editor={editor} />
        {editor.drawing.points.length ? (
          <details className="editor-details">
            <summary>{t('editor.pointList')}</summary>
            <PointList editor={editor} />
          </details>
        ) : null}
      </div>
    </>
  )
}
