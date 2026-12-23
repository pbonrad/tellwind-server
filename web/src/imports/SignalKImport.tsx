import { useId, useMemo, useState, type ReactNode } from 'react'
import type { Import, LineString, MultiLineString, SignalKTrack } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { formatDateTime, formatMonth } from '../format/time.ts'
import { formatDistance, formatDuration } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { useImportSignalK, useSearchSignalK, useSignalKTracks } from './queries.ts'

/**
 * "From Signal K" (0.29): tracks the boat's Signal K recorded that Tellwind does not have. The owner looks for them,
 * selects and imports (owner's decision: never by itself).
 */
export function SignalKImport({ boatId, onDone }: { boatId: string; onDone: (i: Import) => void }) {
  const found = useSignalKTracks(boatId)
  const search = useSearchSignalK(boatId)
  const data = found.data
  const asking = !!data?.search && !data.search.done
  const searchButton = (className: string) => (
    <button type="button" className={className} disabled={search.isPending} onClick={() => search.mutate()}>
      {t(data?.search ? 'imports.sk.again' : 'imports.sk.search')}
    </button>
  )
  return (
    <section className="card imports-sk" aria-labelledby="imports-sk">
      <h2 id="imports-sk">{t('imports.sk.title')}</h2>
      <p className="muted">{t('imports.sk.intro')}</p>
      {found.isPending ? (
        <Loading />
      ) : showError(found) || !data ? (
        <ErrorMessage error={found.error} onRetry={() => void found.refetch()} />
      ) : (
        <>
          {asking ? (
            <p role="status">{t(data.reachable ? 'imports.sk.searching' : 'imports.sk.waiting')}</p>
          ) : (
            <>
              {data.search?.problem ? <p role="status">{t(`imports.sk.problem.${data.search.problem}`)}</p> : null}
              {data.tracks.length ? (
                <Found key={data.search?.requestedAt} boatId={boatId} tracks={data.tracks} askedAt={data.search!.requestedAt} again={data.canSearch ? searchButton('link-button') : null} onDone={onDone} />
              ) : data.search && !data.search.problem ? (
                <p role="status">{t('imports.sk.none')}</p>
              ) : null}
              {data.canSearch ? (
                data.tracks.length ? null : (
                  <div className="imports-actions">{searchButton(data.search ? 'button-secondary' : 'button-primary')}</div>
                )
              ) : (
                <p>{t('imports.sk.cannot')}</p>
              )}
            </>
          )}
          {search.error ? (
            <p className="form-error" role="alert">
              {search.error.message}
            </p>
          ) : null}
        </>
      )}
    </section>
  )
}

const lines = (tracks: SignalKTrack[]): MultiLineString => ({ type: 'MultiLineString', coordinates: tracks.map((x) => x.geometry.coordinates) })

/** `again`: the button for a new search, beside the time of this one. */
function Found({ boatId, tracks, askedAt, again, onDone }: { boatId: string; tracks: SignalKTrack[]; askedAt: string; again: ReactNode; onDone: (i: Import) => void }) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [pointed, setPointed] = useState<LineString | null>(null)
  const run = useImportSignalK(boatId)
  const selected = useMemo(() => tracks.filter((x) => chosen.has(x.start)), [tracks, chosen])
  const all = useMemo(() => lines(tracks), [tracks])
  const picked = useMemo(
    () => selected.map((x) => ({ type: 'Feature' as const, properties: {} as Record<string, never>, geometry: x.geometry })),
    [selected],
  )
  const months = useMemo(() => {
    const by = new Map<string, SignalKTrack[]>()
    for (const x of tracks) {
      const month = formatMonth(x.start)
      by.set(month, [...(by.get(month) ?? []), x])
    }
    return [...by]
  }, [tracks])
  const choose = (some: SignalKTrack[], on: boolean) =>
    setChosen((before) => {
      const next = new Set(before)
      for (const { start } of some) {
        if (on) next.add(start)
        else next.delete(start)
      }
      return next
    })
  const everything = selected.length === tracks.length
  return (
    <>
      <div className="imports-map">
        <BoatMap inPage track={all} start={null} end={null} picked={picked} focus={pointed} fitKey={`${askedAt}-${tracks.length}`} />
      </div>
      <div className="imports-sk-head">
        <div className="imports-sk-count">
          <h3 className="section-label" id="imports-sk-found">
            {tn('imports.sk.found', tracks.length)}
          </h3>
          {tracks.length > 1 ? (
            <button type="button" className="link-button imports-formats" onClick={() => choose(tracks, !everything)}>
              {t(everything ? 'imports.sk.noneSelected' : 'imports.sk.all')}
            </button>
          ) : null}
        </div>
        <span className="imports-formats imports-sk-asked">
          <span className="muted">{t('imports.sk.asOf', { when: formatDateTime(askedAt) })}</span>
          {again}
        </span>
      </div>
      <div className="imports-sk-list" role="group" aria-labelledby="imports-sk-found">
        {months.map(([month, ofMonth]) => (
          <Month key={month} month={month} tracks={ofMonth} chosen={chosen} onChoose={choose} onPoint={setPointed} />
        ))}
      </div>
      {run.error ? (
        <p className="form-error" role="alert">
          {run.error.message}
        </p>
      ) : null}
      <div className="imports-actions">
        <button type="button" className="button-primary" disabled={!selected.length || run.isPending} onClick={() => run.mutate(selected, { onSuccess: onDone })}>
          <Icon name="imports" size={18} />
          {selected.length ? tn('imports.sk.run', selected.length) : t('imports.runNone')}
        </button>
      </div>
    </>
  )
}

/** A month's tracks under a checkbox for all of them. */
function Month({
  month,
  tracks,
  chosen,
  onChoose,
  onPoint,
}: {
  month: string
  tracks: SignalKTrack[]
  chosen: ReadonlySet<string>
  onChoose: (some: SignalKTrack[], on: boolean) => void
  onPoint: (line: LineString | null) => void
}) {
  const id = useId()
  const count = tracks.filter((x) => chosen.has(x.start)).length
  const every = count === tracks.length
  return (
    <section>
      <label className="imports-sk-month">
        <input
          type="checkbox"
          checked={every}
          ref={(el) => {
            if (el) el.indeterminate = count > 0 && !every
          }}
          onChange={() => onChoose(tracks, !every)}
        />
        <span id={id}>{month}</span>
        <span className="muted imports-formats">{tn('count.tracks', tracks.length)}</span>
      </label>
      <ul aria-labelledby={id}>
        {tracks.map((x) => (
          <li key={x.start} onMouseEnter={() => onPoint(x.geometry)} onMouseLeave={() => onPoint(null)}>
            <label>
              <input type="checkbox" checked={chosen.has(x.start)} onChange={(e) => onChoose([x], e.target.checked)} />
              <span className="imports-track-when">{formatDateTime(x.start)}</span>
              <span className="muted imports-track-numbers">
                {x.completes ? `${t('imports.sk.completes')} · ` : ''}
                {formatDistance(x.distance)} · {formatDuration(x.durationSeconds)}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  )
}
