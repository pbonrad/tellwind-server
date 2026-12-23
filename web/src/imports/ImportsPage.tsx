import { useId, useMemo, useState, type DragEvent } from 'react'
import { usePageTitle } from '../app/title.ts'
import { boatName, isOwner } from '../app/boats.ts'
import { Link, useOutletContext } from 'react-router'
import type { Import, ImportPreview, MultiLineString, UserBoat } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDateRange, formatDateTime, fromLocalInput, toLocalInput } from '../format/time.ts'
import { formatDistance, formatDuration, formatLocale } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { SignalKImport } from './SignalKImport.tsx'
import { useImportPreview, useImports, useRunImport, useUndoImport, type ImportChoice, type PickedFile } from './queries.ts'

const ACCEPT = '.gpx,.geojson,.json,.kml,.kmz,.csv'
/** Thinning choices (seconds between kept points); undefined = automatic. */
const THINNING = [undefined, 0, 10, 30, 60, 300] as const

const number = (n: number) => n.toLocaleString(formatLocale())
const fileSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${number(Math.max(1, Math.round(bytes / 1024)))} KB` : `${(bytes / 1024 / 1024).toLocaleString(formatLocale(), { maximumFractionDigits: 1 })} MB`

/**
 * `/boats/{id}/imports`: GPS data from other apps (Traccar, Dawarich, any GPX …). Pick a file, see
 * what it would become (map, tracks, numbers), keep only the time on board, import; every import
 * can be undone as a whole.
 */
export function ImportsPage() {
  const boat = useOutletContext<UserBoat>()
  usePageTitle(t('imports.title'), boatName(boat))
  const [done, setDone] = useState<Import | null>(null)
  if (!isOwner(boat)) {
    return (
      <section className="page imports-page">
        <h1>{t('imports.title')}</h1>
        <p className="card empty">{t('imports.ownerOnly')}</p>
      </section>
    )
  }
  return (
    <section className="page imports-page">
      <h1>{t('imports.title')}</h1>
      <p className="muted imports-intro">{t('imports.intro')}</p>
      {done ? (
        <div className="card imports-done" role="status">
          <Icon name="check" size={20} />
          <p>
            {tn('imports.done', done.accepted, { file: done.fileName })}{' '}
            {done.duplicates ? tn('imports.doneDuplicates', done.duplicates) : null}{' '}
            <Link to={`/boats/${encodeURIComponent(boat.id)}/tracks`}>{t('imports.showTracks')}</Link>
          </p>
          <button type="button" className="icon-button" aria-label={t('common.close')} onClick={() => setDone(null)}>
            <Icon name="close" size={18} />
          </button>
        </div>
      ) : null}
      <NewImport boatId={boat.id} onDone={setDone} />
      {boat.source === 'signalk' ? <SignalKImport boatId={boat.id} onDone={setDone} /> : null}
      <ImportList boatId={boat.id} />
    </section>
  )
}

function NewImport({ boatId, onDone }: { boatId: string; onDone: (i: Import) => void }) {
  const [picked, setPicked] = useState<PickedFile | null>(null)
  const [choice, setChoice] = useState<ImportChoice>({})
  const pick = (file: File | undefined) => {
    if (!file) return
    setPicked({ id: Date.now(), file })
    setChoice({})
  }
  return (
    <section className="card imports-new" aria-labelledby="imports-new">
      <h2 id="imports-new">{t('imports.new')}</h2>
      {picked ? (
        <Preview
          boatId={boatId}
          picked={picked}
          choice={choice}
          onChoice={setChoice}
          onPick={pick}
          onCancel={() => setPicked(null)}
          onDone={(imported) => {
            setPicked(null)
            onDone(imported)
          }}
        />
      ) : (
        <DropZone onPick={pick} />
      )}
    </section>
  )
}

/** Drop a file or choose one. Also the planned routes' import. */
export function DropZone({ onPick, accept = ACCEPT, formats = t('imports.formats') }: { onPick: (file: File | undefined) => void; accept?: string; formats?: string }) {
  const [over, setOver] = useState(false)
  const id = useId()
  const drop = (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    onPick(e.dataTransfer.files[0])
  }
  return (
    <div
      className={`imports-drop${over ? ' imports-drop-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
    >
      <Icon name="imports" size={28} />
      <p>{t('imports.drop')}</p>
      <label className="button-primary" htmlFor={id}>
        {t('imports.choose')}
      </label>
      <input
        id={id}
        className="visually-hidden"
        type="file"
        accept={accept}
        onChange={(e) => {
          onPick(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      <p className="muted imports-formats">{formats}</p>
    </div>
  )
}

function Preview({
  boatId,
  picked,
  choice,
  onChoice,
  onPick,
  onCancel,
  onDone,
}: {
  boatId: string
  picked: PickedFile
  choice: ImportChoice
  onChoice: (c: ImportChoice) => void
  onPick: (file: File | undefined) => void
  onCancel: () => void
  onDone: (i: Import) => void
}) {
  const preview = useImportPreview(boatId, picked, choice)
  const run = useRunImport(boatId)
  const otherId = useId()
  const p = preview.data
  return (
    <div className="imports-preview">
      <div className="imports-file">
        <Icon name="file" size={20} />
        <span className="imports-file-name">{picked.file.name}</span>
        <span className="muted">{fileSize(picked.file.size)}</span>
        <label className="button-quiet imports-other" htmlFor={otherId}>
          {t('imports.other')}
        </label>
        <input
          id={otherId}
          className="visually-hidden"
          type="file"
          accept={ACCEPT}
          onChange={(e) => {
            onPick(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </div>

      {preview.isError ? (
        <div className="form-error imports-error" role="alert">
          <strong>{t('imports.cannotRead')}</strong> {preview.error.message}
        </div>
      ) : !p ? (
        <Loading />
      ) : (
        <PreviewDetails preview={p} choice={choice} onChoice={onChoice} updating={preview.isFetching} />
      )}

      {run.error ? (
        <p className="form-error" role="alert">
          {run.error.message}
        </p>
      ) : null}
      <div className="imports-actions">
        <button
          type="button"
          className="button-primary"
          disabled={!p || preview.isFetching || preview.isError || p.points.kept === 0 || run.isPending}
          onClick={() => run.mutate({ picked, choice }, { onSuccess: onDone })}
        >
          <Icon name="imports" size={18} />
          {p && !preview.isError ? tn('imports.run', p.points.kept, { n: number(p.points.kept) }) : t('imports.runNone')}
        </button>
        <button type="button" className="button-quiet" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  )
}

function PreviewDetails({
  preview: p,
  choice,
  onChoice,
  updating,
}: {
  preview: ImportPreview
  choice: ImportChoice
  onChoice: (c: ImportChoice) => void
  updating: boolean
}) {
  // the file's whole span, from the first preview (no range chosen yet)
  const [span] = useState(() => ({ from: p.from, to: p.to }))
  const lines = useMemo<MultiLineString | null>(
    () => (p.tracks.length ? { type: 'MultiLineString', coordinates: p.tracks.map((x) => x.geometry.coordinates) } : null),
    [p.tracks],
  )
  const first = lines?.coordinates[0]?.[0]
  const lastLine = lines?.coordinates[lines.coordinates.length - 1]
  const last = lastLine?.[lastLine.length - 1]
  const distance = p.tracks.reduce((s, x) => s + x.distance, 0)
  const fromId = useId()
  const toId = useId()
  const thinId = useId()
  const ranged = choice.from !== undefined || choice.to !== undefined

  const setRange = (from: string | undefined, to: string | undefined) => {
    const next: ImportChoice = { ...choice }
    if (from) next.from = from
    else delete next.from
    if (to) next.to = to
    else delete next.to
    onChoice(next)
  }
  // a time field holds minutes: "to" covers that whole minute
  const endOfMinute = (iso: string | undefined) => (iso ? new Date(Date.parse(iso) + 59_999).toISOString() : undefined)

  return (
    <div className={`imports-details${updating ? ' imports-updating' : ''}`} aria-busy={updating}>
      {lines ? (
        <div className="imports-map">
          <BoatMap
            inPage
            track={lines}
            start={first ? { latitude: first[1]!, longitude: first[0]! } : null}
            end={last ? { latitude: last[1]!, longitude: last[0]! } : null}
            fitKey={`${p.fileName}-${p.from}-${p.to}-${p.tracks.length}`}
          />
        </div>
      ) : null}

      <div className="track-stats imports-stats">
        <Stat label={t('imports.points')} text={number(p.points.kept)} />
        <Stat label={t('imports.tracks')} text={number(p.tracks.length)} />
        <Stat label={t('dash.distance')} text={formatDistance(distance)} />
      </div>
      {p.from && p.to ? <p className="muted imports-period">{formatDateRange(p.from, p.to)}</p> : null}

      <fieldset className="imports-range">
        <legend>{t('imports.range')}</legend>
        <p className="muted imports-hint">{t('imports.rangeHint')}</p>
        <div className="imports-range-fields">
          <label className="field" htmlFor={fromId}>
            <span>{t('imports.from')}</span>
            <input
              id={fromId}
              type="datetime-local"
              value={toLocalInput(choice.from ?? span.from ?? '')}
              onChange={(e) => setRange(fromLocalInput(e.target.value), choice.to)}
            />
          </label>
          <label className="field" htmlFor={toId}>
            <span>{t('imports.to')}</span>
            <input
              id={toId}
              type="datetime-local"
              value={toLocalInput(choice.to ?? span.to ?? '')}
              onChange={(e) => setRange(choice.from, endOfMinute(fromLocalInput(e.target.value)))}
            />
          </label>
        </div>
        {ranged ? (
          <button type="button" className="button-quiet imports-whole" onClick={() => setRange(undefined, undefined)}>
            {t('imports.wholeFile')}
          </button>
        ) : null}
      </fieldset>

      {p.tracks.length ? (
        <section className="imports-tracks" aria-label={tn('imports.trackList', p.tracks.length)}>
          <h3 className="section-label">{tn('imports.trackList', p.tracks.length)}</h3>
          <ol>
            {p.tracks.map((tr) => (
              <li key={tr.start}>
                <span className="imports-track-when">{formatDateTime(tr.start)}</span>
                <span className="muted imports-track-numbers">
                  {formatDistance(tr.distance)} · {formatDuration(tr.durationSeconds)}
                </span>
                {p.tracks.length > 1 ? (
                  <button type="button" className="button-quiet imports-only" onClick={() => setRange(tr.start, tr.end)}>
                    {t('imports.onlyThis')}
                  </button>
                ) : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {p.notes.length ? (
        <ul className="imports-warnings" aria-label={t('imports.notes')}>
          {p.notes.map((n) => (
            <li key={n.code}>
              <Icon name="info" size={16} />
              <span>{noteText(n)}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <details className="imports-more">
        <summary>{t('imports.more')}</summary>
        <dl className="imports-counts">
          <Count label={t('imports.count.inFile')} n={p.points.inFile} />
          <Count label={t('imports.count.outsideRange')} n={p.points.outsideRange} />
          <Count label={t('imports.count.invalid')} n={p.points.invalid} />
          <Count label={t('imports.count.thinned')} n={p.points.thinned} />
          <Count label={t('imports.count.outliers')} n={p.points.outliers} />
          <Count label={t('imports.count.alreadyStored')} n={p.points.alreadyStored} />
        </dl>
        <label className="field imports-thinning" htmlFor={thinId}>
          <span>{t('imports.thinning')}</span>
          <select
            id={thinId}
            value={choice.minInterval === undefined ? 'auto' : String(choice.minInterval)}
            onChange={(e) => {
              const next = { ...choice }
              if (e.target.value === 'auto') delete next.minInterval
              else next.minInterval = Number(e.target.value)
              onChoice(next)
            }}
          >
            {THINNING.map((s) => (
              <option key={s ?? 'auto'} value={s === undefined ? 'auto' : String(s)}>
                {s === undefined
                  ? t('imports.thin.auto')
                  : s === 0
                    ? t('imports.thin.every')
                    : t('imports.thin.one', { duration: formatDuration(s) })}
              </option>
            ))}
          </select>
        </label>
        {p.spacing.typicalSeconds !== null ? (
          <p className="muted imports-hint">{t('imports.spacing', { duration: formatDuration(p.spacing.typicalSeconds) })}</p>
        ) : null}
      </details>
    </div>
  )
}

/** A preview note in the app's language (the server's `warnings` are English only). */
function noteText(n: ImportPreview['notes'][number]): string {
  const count = n.count ?? 0
  const duration = formatDuration(n.seconds ?? 0)
  switch (n.code) {
    case 'existing':
      return tn('imports.note.existing', count, { n: number(count) })
    case 'outliers':
      return tn('imports.note.outliers', count, { n: number(count) })
    case 'spacing':
      return t('imports.note.spacing', { duration, gap: formatDuration(n.maxGapSeconds ?? 0) })
    case 'thinned':
      return t('imports.note.thinned', { duration })
    case 'sparse':
      return t('imports.note.sparse', { duration })
    default:
      return t(`imports.note.${n.code}`)
  }
}

function Stat({ label, text }: { label: string; text: string }) {
  return (
    <div className="stat">
      <span className="stat-value">{text}</span>
      <span className="stat-label">{label}</span>
    </div>
  )
}

function Count({ label, n }: { label: string; n: number }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{number(n)}</dd>
    </div>
  )
}

function ImportList({ boatId }: { boatId: string }) {
  const imports = useImports(boatId)
  if (imports.isPending) return <Loading />
  if (showError(imports) || imports.data === undefined) return <ErrorMessage error={imports.error} onRetry={() => void imports.refetch()} />
  if (!imports.data.length) return null
  return (
    <section className="imports-list" aria-labelledby="imports-done">
      <h2 id="imports-done" className="section-label">
        {t('imports.earlier')}
      </h2>
      <ul>
        {imports.data.map((i) => (
          <ImportRow key={i.id} boatId={boatId} item={i} />
        ))}
      </ul>
    </section>
  )
}

function ImportRow({ boatId, item }: { boatId: string; item: Import }) {
  const [confirm, setConfirm] = useState(false)
  const undo = useUndoImport(boatId)
  return (
    <li className="imports-item">
      <span className="imports-kind" aria-hidden="true">
        <Icon name="file" size={20} />
      </span>
      <div className="imports-main">
        <p className="imports-item-name">
          {item.fileName} {item.format === 'signalk' ? null : <span className="badge">{item.format.toUpperCase()}</span>}
        </p>
        <p className="muted">{formatDateRange(item.from, item.to)}</p>
        <p className="muted">
          {tn('imports.accepted', item.accepted, { n: number(item.accepted) })}
          {item.duplicates ? ` · ${tn('imports.duplicates', item.duplicates, { n: number(item.duplicates) })}` : ''}
          {' · '}
          {t('imports.importedOn', { when: formatDateTime(item.createdAt) })}
        </p>
      </div>
      <button type="button" className="button-secondary" onClick={() => setConfirm(true)} aria-label={t('imports.undoFile', { file: item.fileName })}>
        <Icon name="undo" size={18} />
        <span className="imports-undo-text">{t('imports.undo')}</span>
      </button>
      {confirm ? (
        <Dialog
          title={t('imports.undoQuestion')}
          onClose={() => {
            setConfirm(false)
            undo.reset()
          }}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={() => setConfirm(false)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="button-danger" disabled={undo.isPending} onClick={() => undo.mutate(item.id)}>
                <Icon name="undo" size={18} />
                {t('imports.undoConfirm')}
              </button>
            </>
          }
        >
          <p>
            <strong>{item.fileName}</strong>
          </p>
          <p className="muted">{tn('imports.undoText', item.accepted, { n: number(item.accepted) })}</p>
          {undo.error ? (
            <p className="form-error" role="alert">
              {undo.error.message}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </li>
  )
}
