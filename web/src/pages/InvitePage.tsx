import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, isApiError } from '../api/client.ts'
import type { InviteAccept, InviteInfo } from '../api/schema.gen.ts'
import { MIN_PASSWORD, SESSION_KEY, useLogout } from '../app/session.ts'
import { usePageTitle } from '../app/title.ts'
import { ThemeToggle } from '../components/ThemeToggle.tsx'
import { formatDateTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { errorText, Loading } from './misc.tsx'

const USERNAME = /^[A-Za-z0-9._@-]{1,100}$/

/**
 * `/invite/:token`: the page behind an invite link (public). A new account joins the boat's crew
 * (logged in at once); someone logged in on this device can join with their account instead.
 */
export function InvitePage() {
  usePageTitle(t('invite.title'))
  const { token = '' } = useParams()
  const client = useQueryClient()
  const navigate = useNavigate()
  const info = useQuery({
    queryKey: ['invite', token],
    queryFn: ({ signal }) => api('getInvite', { params: { token }, signal }),
    staleTime: 0,
    retry: false,
  })
  const join = useMutation({
    // without username and password: as the account logged in on this device
    mutationFn: (body: InviteAccept | undefined) => api('acceptInvite', { params: { token }, body: body ?? {} }),
    onSuccess: (res) => {
      // a new account is logged in now; either way the boat list has changed
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] })
      client.setQueryData(SESSION_KEY, { user: res.user })
      navigate(`/boats/${encodeURIComponent(res.boatId)}`, { replace: true })
    },
  })

  let body
  if (info.isPending) body = <Loading />
  else if (info.isError) {
    body = isApiError(info.error, 404) ? (
      <>
        <h1>{t('invite.goneTitle')}</h1>
        <p>{t('invite.goneText')}</p>
      </>
    ) : (
      <p className="form-error" role="alert">
        {isApiError(info.error, 429) ? t('login.rateLimited') : errorText(info.error)}
      </p>
    )
  } else body = <Join info={info.data} token={token} join={join} onOtherAccount={() => void info.refetch()} />

  return (
    <main className="login" id="main">
      <ThemeToggle className="login-theme" />
      <div className="card login-card setup-card invite-card">{body}</div>
    </main>
  )
}

type JoinMutation = ReturnType<typeof useMutation<{ boatId: string; user: { username: string } }, Error, InviteAccept | undefined>>

function Join({ info, token, join, onOtherAccount }: { info: InviteInfo; token: string; join: JoinMutation; onOtherAccount: () => void }) {
  const logout = useLogout()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [problem, setProblem] = useState<string>()
  const boat = info.boatName ?? t('boat.unnamed')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const name = username.trim()
    const local = !USERNAME.test(name)
      ? t('firstRun.usernameInvalid')
      : password.length < MIN_PASSWORD
        ? t('firstRun.passwordShort', { n: MIN_PASSWORD })
        : password !== repeat
          ? t('firstRun.passwordsDiffer')
          : undefined
    setProblem(local)
    if (!local) join.mutate({ username: name, password })
  }

  const err = join.error
  const message =
    problem ??
    (!err
      ? undefined
      : isApiError(err, 409)
        ? info.user
          ? t('invite.aboard')
          : t('invite.taken')
        : isApiError(err, 404)
          ? t('invite.goneText')
          : isApiError(err, 429)
            ? t('login.rateLimited')
            : isApiError(err, 400)
              ? err.message
              : errorText(err))

  return (
    <>
      <div className="login-brand">
        <img src="/favicon.svg" alt="" width={48} height={48} />
        <div>
          <h1>{t('invite.title')}</h1>
          <p className="muted">{info.owner ? t('invite.text', { owner: info.owner, boat }) : t('invite.textNoOwner', { boat })}</p>
        </div>
      </div>
      <p className="field-hint">{t('invite.until', { date: formatDateTime(info.expiresAt) })}</p>
      {info.user ? (
        <>
          <p>{t('invite.loggedIn', { name: info.user.username })}</p>
          {message ? (
            <p className="form-error" role="alert">
              {message} {isApiError(err, 409) ? <Link to="/">{t('invite.open', { boat })}</Link> : null}
            </p>
          ) : null}
          <button type="button" className="button-primary" disabled={join.isPending} onClick={() => join.mutate(undefined)}>
            {join.isPending ? t('invite.joining') : t('invite.joinAs', { name: info.user.username })}
          </button>
          <button
            type="button"
            className="button-quiet invite-other"
            disabled={logout.isPending}
            onClick={() => logout.mutate(undefined, { onSettled: onOtherAccount })}
          >
            {t('invite.otherAccount')}
          </button>
        </>
      ) : (
        <form onSubmit={submit}>
          <p>{t('invite.newAccount')}</p>
          <label className="field">
            <span>{t('login.username')}</span>
            <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(e) => setUsername(e.target.value)} />
          </label>
          <label className="field">
            <span>{t('login.password')}</span>
            <input
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={MIN_PASSWORD}
              aria-describedby="invite-password-hint"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <p className="field-hint" id="invite-password-hint">
            {t('firstRun.passwordHint', { n: MIN_PASSWORD })}
          </p>
          <label className="field">
            <span>{t('firstRun.repeat')}</span>
            <input name="repeat" type="password" autoComplete="new-password" required value={repeat} onChange={(e) => setRepeat(e.target.value)} />
          </label>
          {message ? (
            <p className="form-error" role="alert">
              {message}
            </p>
          ) : null}
          <button type="submit" className="button-primary" disabled={join.isPending}>
            {join.isPending ? t('invite.joining') : t('invite.submit', { boat })}
          </button>
          <p className="invite-login">
            {t('invite.haveAccount')} <Link to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>{t('login.submit')}</Link>
          </p>
        </form>
      )}
    </>
  )
}
