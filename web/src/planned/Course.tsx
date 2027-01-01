import { useState } from 'react'
import type { Course } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { formatTime } from '../format/time.ts'
import { formatDistance, formatDuration } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'
import { useCourse, useRoute, useStartCourse, useStopCourse } from './queries.ts'

/** What the boat is to follow: an end of one of its routes. */
export interface CourseTarget {
  routeId: string
  reverse: boolean
}

const follows = (c: Course, target: CourseTarget | null) =>
  !!target && c.following?.source === 'signalk' && c.following.routeId === target.routeId && c.following.reverse === target.reverse

/** Another of the boat's routes, or this one the other way: what is left after the destination was changed. */
export const leadsElsewhere = (c: Course, target: CourseTarget | null) => !!target && c.following?.source === 'signalk' && c.following.routeId !== null && !follows(c, target)

/**
 * The course on the boat's instruments (0.26, owner's decisions: the next waypoint only, no cross-track error or
 * steering values; owner and crew only). With a destination it can be sent to the boat, which has the last word:
 * course control must be switched on in the plugin there, the pilot not be in Track mode, and a course of the plotter
 * stays. First section of the dashboard's Instruments tab; `compact`: only the state and the buttons (route page).
 * `notice` (2027-01-01): after another destination was chosen the instruments still lead to the old one, easily missed, so it is said above the
 * tabs, with the button; the section then goes without (`noticed`). Nothing while they follow the destination, or a course of their own.
 */
export function CourseOnBoard({ boatId, course: c, target, compact = false, notice = false, noticed = false }: { boatId: string; course: Course | null; target: CourseTarget | null; compact?: boolean; notice?: boolean; noticed?: boolean }) {
  const start = useStartCourse(boatId)
  const stop = useStopCourse(boatId)
  const [asking, setAsking] = useState<'start' | 'stop' | null>(null)
  const elsewhere = !!c && leadsElsewhere(c, target)
  const old = useRoute(boatId, notice && elsewhere ? c.following!.routeId : null).data
  if (!c || (notice && !elsewhere)) return null
  const f = c.following
  const following = follows(c, target)
  const possible = c.control && c.reachable && !c.pending && f?.source !== 'plotter'
  const canStart = possible && !!target && !following && !(noticed && elsewhere)
  const canStop = possible && !!f && !compact && !notice
  if (!f && !canStart && !c.pending && !c.problem) return null

  /** The state as a word for the badge, and as a sentence. */
  const [badge, state] = c.pending
    ? c.pending === 'start'
      ? [t('course.badge.sending'), t('course.sending')]
      : [t('course.badge.stopping'), t('course.stopping')]
    : !f
      ? [null, null]
      : f.source === 'plotter'
        ? [t('course.badge.plotter'), t('course.plotter')]
        : following
          ? [t('course.badge.active'), t('course.following')]
          : f.routeId
            ? [t('course.badge.otherRoute'), t('course.otherRoute')]
            : [t('course.badge.other'), t('course.other')]
  const numbers = f
    ? [f.distance !== null ? formatDistance(f.distance) : null, f.timeToGo !== null && f.timeToGo >= 60 ? formatDuration(f.timeToGo) : null].filter(Boolean)
    : []
  const close = () => {
    setAsking(null)
    start.reset()
    stop.reset()
  }
  const run = asking === 'stop' ? stop : start
  const go = () => {
    if (asking === 'stop') stop.mutate(undefined, { onSuccess: close })
    else if (target) start.mutate({ routeId: target.routeId, reverse: target.reverse, replace: !!f }, { onSuccess: close })
  }

  return (
    <section className={notice ? 'course-on-board course-notice' : 'course-on-board'} aria-label={t(notice ? 'course.noticeTitle' : 'course.title')}>
      <div className="course-text">
        {notice ? (
          <p className="course-state" role="status">
            {c.pending ? state : old ? t('course.stillTo', { place: shortEndName(f!.reverse ? old.start : old.end) }) : t('course.otherRoute')}
          </p>
        ) : compact ? (
          state ? (
            <p className="course-state" role="status">
              {state}
            </p>
          ) : null
        ) : (
          <div className="course-head">
            <h2 className="section-label">{t('course.heading')}</h2>
            {/* a word is enough here (owner's wish 2026-12-23) */}
            {badge ? (
              <span className={following && !c.pending ? 'badge-live' : 'badge'} role="status" title={state ?? undefined}>
                {badge}
              </span>
            ) : null}
          </div>
        )}
        {f && !compact && !notice && (f.point !== null || numbers.length) ? (
          <>
            <p className="course-next">
              {[f.point !== null && f.pointTotal !== null ? t('course.waypointOf', { point: f.point, total: f.pointTotal }) : t('course.waypoint'), ...numbers].join(' · ')}
            </p>
            {/* only once the boat stops answering, when the numbers are old (owner's wish 2026-12-23) */}
            {c.reachable ? null : <p className="muted course-next">{t('course.asOf', { time: formatTime(f.asOf) })}</p>}
          </>
        ) : null}
        {c.problem && !c.pending && !(noticed && elsewhere) && !(c.problem === 'pilot_mode_unknown' && c.pilotModeUnknown) ? <p className="course-problem">{t(`course.problem.${c.problem}`)}</p> : null}
        {possible && c.pilotModeUnknown && !c.pilotInTrackMode && canStart ? <p className="muted course-next">{t('course.pilotModeUnknown')}</p> : null}
        {possible && c.pilotModeUnknown && following && f?.point !== f?.pointTotal ? <p className="muted course-next">{t('course.pilotModeUnknownRunning')}</p> : null}
        {possible && c.pilotInTrackMode && (canStart || canStop) ? <p className="muted course-next">{t('course.problem.pilot_in_track_mode')}</p> : null}
      </div>
      {canStart ? (
        <button type="button" className="button-secondary button-small" disabled={c.pilotInTrackMode || c.pilotModeUnknown} onClick={() => setAsking('start')}>
          {t('course.send')}
        </button>
      ) : canStop ? (
        <button type="button" className="button-secondary button-small" disabled={c.pilotInTrackMode} onClick={() => setAsking('stop')}>
          {t('course.stop')}
        </button>
      ) : null}
      {asking ? (
        <Dialog
          title={t(asking === 'start' ? 'course.sendTitle' : 'course.stopTitle')}
          onClose={close}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={close}>
                {t('common.cancel')}
              </button>
              <button type="button" className="button-primary" disabled={run.isPending} onClick={go}>
                {t(asking === 'start' ? 'course.send' : 'course.stop')}
              </button>
            </>
          }
        >
          {asking === 'start' ? (
            <>
              {f ? <p>{t('course.replaces')}</p> : null}
              <p>{t('course.sendText')}</p>
              <p className="muted">{t('course.notForNavigation')}</p>
            </>
          ) : (
            <p>{t('course.stopText')}</p>
          )}
          {run.error ? (
            <p className="form-error" role="alert">
              {errorText(run.error)}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </section>
  )
}

/** A route's page, under its ends: the same while the route is the destination. */
export function RouteCourse({ boatId, routeId }: { boatId: string; routeId: string }) {
  const { data } = useCourse(boatId)
  if (data?.destination?.routeId !== routeId) return null
  return <CourseOnBoard boatId={boatId} course={data.course} target={data.destination} compact />
}
