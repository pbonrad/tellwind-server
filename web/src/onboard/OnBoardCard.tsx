import { useMutation } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { api } from '../api/client.ts'
import type { BoatWithStatus } from '../api/schema.gen.ts'
import { t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'
import { onBoardAddress, parseAddress } from './address.ts'
import { useOnBoard } from './link.ts'

const GUIDE = 'https://github.com/pbonrad/tellwind-server#live-on-board'

/** "Live on board": where this device finds the boat's Signal K, and whether it answers now. */
export function OnBoardCard({ boat, reload = () => window.location.reload() }: { boat: BoatWithStatus; reload?: () => void }) {
  const headingId = useId()
  const inputId = useId()
  const [address] = useState(onBoardAddress)
  const [text, setText] = useState(address ?? '')
  const [bad, setBad] = useState(false)
  const { state } = useOnBoard(boat)
  const save = useMutation({
    mutationFn: (to: string | null) => api('setOnBoardAddress', { body: { address: to } }),
    // the page has to be loaded anew before the browser lets it connect there
    onSuccess: reload,
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const to = text.trim() ? parseAddress(text) : null
    if (to === undefined) return setBad(true)
    save.mutate(to)
  }
  return (
    <section className="card settings-card" aria-labelledby={headingId} id="on-board">
      <h2 id={headingId}>{t('onboard.title')}</h2>
      <p className="muted">
        {t('onboard.text')}{' '}
        <a href={GUIDE} target="_blank" rel="noreferrer">
          {t('onboard.guide')}
        </a>
      </p>
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor={inputId}>{t('onboard.address')}</label>
          <div className="settings-inline">
            <input
              id={inputId}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setBad(false)
                save.reset()
              }}
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              maxLength={300}
              placeholder="https://raspberrypi.local:3443"
              aria-invalid={bad}
            />
            <button type="submit" className="button-secondary" disabled={save.isPending || text.trim() === (address ?? '')}>
              {t('settings.save')}
            </button>
          </div>
        </div>
      </form>
      {bad || save.isError ? (
        <p className="form-error" role="alert">
          {bad ? t('onboard.badAddress') : t('settings.saveFailed', { message: errorText(save.error) })}
        </p>
      ) : null}
      {state === 'off' ? null : (
        <p role="status" className={state === 'live' ? 'on-board-mark' : 'muted'}>
          {state === 'live' ? <span className="on-board-dot" aria-hidden="true" /> : null}
          {t(`onboard.state.${state}`)}
        </p>
      )}
    </section>
  )
}
