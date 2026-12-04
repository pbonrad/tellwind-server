import { useEffect, useId, useRef, useState } from 'react'
import type { Track } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { t, type MessageKey } from '../i18n/index.ts'
import { useMapStyle } from '../map/mapPreference.ts'
import type { Replay } from './replay.ts'

/** Can this browser encode a video at all (WebCodecs)? */
const canMakeVideo = () => typeof window !== 'undefined' && 'VideoEncoder' in window

const LENGTHS = [15, 30, 60, 120, 180] as const
const MIN_SECONDS = 5
const MAX_SECONDS = 600

type State =
  | { step: 'choose' }
  | { step: 'making'; progress: number }
  | { step: 'done'; url: string; fileName: string }
  | { step: 'failed'; message: string }

const lengthLabel = (n: number) =>
  n < 60 ? t('video.seconds', { n }) : n === 60 ? t('video.minute') : t('video.minutes', { n: n / 60 })

function save(url: string, fileName: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.append(a)
  a.click()
  a.remove()
}

/** Choose the length, make the video in the browser (with progress, cancellable), download it. */
export function VideoDialog({ track, replay, boatName, onClose }: { track: Track; replay: Replay; boatName: string; onClose: () => void }) {
  const style = useMapStyle('nautical')
  const [preset, setPreset] = useState<number | 'custom'>(30)
  const [custom, setCustom] = useState('45')
  const [ghost, setGhost] = useState(true)
  const [caption, setCaption] = useState(true)
  const [state, setState] = useState<State>({ step: 'choose' })
  const abort = useRef<AbortController | null>(null)
  const lengthId = useId()
  const customId = useId()
  const seconds = preset === 'custom' ? Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Math.round(Number(custom) || 0))) : preset
  const speed = Math.max(1, Math.round((replay.end - replay.start) / 1000 / Math.max(1, seconds - 3)))
  const supported = canMakeVideo()

  // closing stops a video being made and frees a finished one
  useEffect(
    () => () => {
      abort.current?.abort()
    },
    [],
  )
  useEffect(() => {
    if (state.step !== 'done') return
    const url = state.url
    return () => URL.revokeObjectURL(url)
  }, [state])

  const start = async () => {
    const controller = new AbortController()
    abort.current = controller
    setState({ step: 'making', progress: 0 })
    try {
      // the encoder and muxer load only when a video is made (≈ 250 KB, not for every visitor)
      const { makeVideo } = await import('./video.ts')
      const result = await makeVideo(track, replay, {
        seconds,
        style,
        boatName,
        ghost,
        caption,
        signal: controller.signal,
        onProgress: (progress) => setState({ step: 'making', progress }),
      })
      const url = URL.createObjectURL(result.blob)
      setState({ step: 'done', url, fileName: result.fileName })
      save(url, result.fileName)
    } catch (err) {
      if (controller.signal.aborted) setState({ step: 'choose' })
      else setState({ step: 'failed', message: err instanceof Error ? err.message : String(err) })
    } finally {
      abort.current = null
    }
  }

  const making = state.step === 'making'
  return (
    <Dialog
      title={t('video.title')}
      className="dialog-wide"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button-quiet" onClick={making ? () => abort.current?.abort() : onClose}>
            {state.step === 'done' ? t('common.close') : t('common.cancel')}
          </button>
          {state.step === 'done' ? (
            <button type="button" className="button-primary" onClick={() => save(state.url, state.fileName)}>
              {t('video.again')}
            </button>
          ) : (
            <button type="button" className="button-primary" onClick={() => void start()} disabled={!supported || making}>
              {t('video.make')}
            </button>
          )}
        </>
      }
    >
      <p className="muted">{t('video.intro')}</p>
      {supported ? null : (
        <p className="form-error" role="alert">
          {t('video.unsupported')}
        </p>
      )}
      <div className="field">
        <label htmlFor={lengthId}>{t('video.length')}</label>
        <select
          id={lengthId}
          value={preset}
          disabled={making}
          onChange={(e) => setPreset(e.target.value === 'custom' ? 'custom' : Number(e.target.value))}
        >
          {LENGTHS.map((n) => (
            <option key={n} value={n}>
              {lengthLabel(n)}
            </option>
          ))}
          <option value="custom">{t('video.custom')}</option>
        </select>
      </div>
      {preset === 'custom' ? (
        <div className="field">
          <label htmlFor={customId}>{t('video.customSeconds')}</label>
          <input
            id={customId}
            type="number"
            inputMode="numeric"
            min={MIN_SECONDS}
            max={MAX_SECONDS}
            value={custom}
            disabled={making}
            onChange={(e) => setCustom(e.target.value)}
          />
        </div>
      ) : null}
      <fieldset className="video-options">
        <legend>{t('video.show')}</legend>
        <label className="share-details">
          <input type="checkbox" checked={ghost} disabled={making} onChange={(e) => setGhost(e.target.checked)} />
          <span>
            {t('video.ghost')}
            <span className="muted share-details-hint">{t('video.ghostHint')}</span>
          </span>
        </label>
        <label className="share-details">
          <input type="checkbox" checked={caption} disabled={making} onChange={(e) => setCaption(e.target.checked)} />
          <span>
            {t('video.caption')}
            <span className="muted share-details-hint">{t('video.captionHint')}</span>
          </span>
        </label>
      </fieldset>
      <p className="field-hint muted">
        {t('video.speedNote', { n: speed })} {t('video.mapStyle', { style: t(`map.style.${style}` as MessageKey) })}
      </p>
      <div className="video-status" role="status">
        {state.step === 'making' ? (
          <>
            <progress value={state.progress} max={1} aria-label={t('video.making', { percent: Math.round(state.progress * 100) })} />
            <span>
              {t('video.making', { percent: Math.round(state.progress * 100) })} {t('video.keepOpen')}
            </span>
          </>
        ) : state.step === 'done' ? (
          <span>{t('video.done', { file: state.fileName })}</span>
        ) : null}
      </div>
      {state.step === 'failed' ? (
        <p className="form-error" role="alert">
          {t('video.failed', { message: state.message })}
        </p>
      ) : null}
    </Dialog>
  )
}
