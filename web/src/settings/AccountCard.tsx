import { useId, useState, type FormEvent } from 'react'
import { isApiError } from '../api/client.ts'
import { MIN_PASSWORD, useSession } from '../app/session.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'
import { useChangePassword } from './queries.ts'

/**
 * The logged-in user: username and a "Change password" button that opens the form in a dialog.
 */
export function AccountCard() {
  const session = useSession()
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState(false)
  const headingId = useId()
  const username = session.data?.user.username ?? ''
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('settings.account')}</h2>
      <dl className="settings-facts">
        <dt>{t('settings.username')}</dt>
        <dd>{username}</dd>
        <dt>{t('settings.password')}</dt>
        <dd className="settings-row-action">
          <span aria-hidden="true">••••••••</span>
          <button
            type="button"
            className="button-quiet"
            onClick={() => {
              setDone(false)
              setOpen(true)
            }}
          >
            <Icon name="pencil" size={16} />
            {t('settings.passwordTitle')}
          </button>
        </dd>
      </dl>
      <p className="settings-saved" role="status">
        {done ? (
          <>
            <Icon name="check" size={16} /> {t('settings.passwordChanged')}
          </>
        ) : null}
      </p>
      {open ? (
        <PasswordDialog
          username={username}
          onClose={() => setOpen(false)}
          onChanged={() => {
            setOpen(false)
            setDone(true)
          }}
        />
      ) : null}
    </section>
  )
}

/**
 * The password change (current password required). The server logs out every other device; this
 * one gets a new session and stays.
 */
function PasswordDialog({ username, onClose, onChanged }: { username: string; onClose: () => void; onChanged: () => void }) {
  const change = useChangePassword()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const hintId = useId()
  const formId = useId()

  const edit = (set: (v: string) => void) => (v: string) => {
    set(v)
    setProblem(null)
    change.reset()
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const local =
      next.length < MIN_PASSWORD
        ? t('firstRun.passwordShort', { n: MIN_PASSWORD })
        : next !== repeat
          ? t('firstRun.passwordsDiffer')
          : null
    setProblem(local)
    if (local) return
    change.mutate(
      { currentPassword: current, newPassword: next },
      { onSuccess: onChanged },
    )
  }

  const failure = change.isError
    ? isApiError(change.error, 403)
      ? t('settings.passwordWrong')
      : isApiError(change.error, 429)
        ? t('settings.passwordTooMany')
        : t('settings.passwordFailed', { message: errorText(change.error) })
    : null
  const message = problem ?? failure

  return (
    <Dialog
      title={t('settings.passwordTitle')}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" form={formId} className="button-primary" disabled={change.isPending}>
            {change.isPending ? t('settings.passwordSaving') : t('settings.passwordSubmit')}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="password-form">
        {/* for password managers: which account this password belongs to */}
        <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
        <label className="field">
          <span>{t('settings.currentPassword')}</span>
          <input
            type="password"
            name="current-password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => edit(setCurrent)(e.target.value)}
          />
        </label>
        <label className="field">
          <span>{t('settings.newPassword')}</span>
          <input
            type="password"
            name="new-password"
            autoComplete="new-password"
            required
            minLength={MIN_PASSWORD}
            aria-describedby={hintId}
            value={next}
            onChange={(e) => edit(setNext)(e.target.value)}
          />
        </label>
        <p className="field-hint" id={hintId}>
          {t('firstRun.passwordHint', { n: MIN_PASSWORD })}
        </p>
        <label className="field">
          <span>{t('settings.repeatPassword')}</span>
          <input
            type="password"
            name="repeat-password"
            autoComplete="new-password"
            required
            value={repeat}
            onChange={(e) => edit(setRepeat)(e.target.value)}
          />
        </label>
        {message ? (
          <p className="form-error" role="alert">
            {message}
          </p>
        ) : null}
        <p className="field-hint">{t('settings.passwordOthers')}</p>
      </form>
    </Dialog>
  )
}
