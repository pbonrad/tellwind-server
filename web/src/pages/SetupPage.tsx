import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router'
import { api, isApiError } from '../api/client.ts'
import type { SetupRequest } from '../api/schema.gen.ts'
import { SESSION_KEY, useSession } from '../app/session.ts'
import { usePageTitle } from '../app/title.ts'
import { ThemeToggle } from '../components/ThemeToggle.tsx'
import { t } from '../i18n/index.ts'
import { errorText, Loading } from './misc.tsx'

export const SETUP_KEY = ['setup'] as const
const MIN_PASSWORD = 10
const USERNAME = /^[A-Za-z0-9._@-]{1,100}$/

/** Is there an account yet? (No session needed.) */
export function useSetupState() {
  return useQuery({ queryKey: SETUP_KEY, queryFn: ({ signal }) => api('getSetup', { signal }), staleTime: 0, retry: 1 })
}

/**
 * First run: create the first account with the setup code (SETUP_CODE from `.env`, or the one the
 * server wrote to its log). Logged in afterwards; the app then asks to set up the boat.
 */
export function SetupPage() {
  usePageTitle(t('firstRun.title'))
  const session = useSession()
  const state = useSetupState()
  const client = useQueryClient()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [code, setCode] = useState(params.get('code') ?? '')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [problem, setProblem] = useState<string | undefined>()
  const create = useMutation({
    mutationFn: (body: SetupRequest) => api('setup', { body }),
    onSuccess: (s) => {
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] })
      client.setQueryData(SESSION_KEY, s)
      navigate('/', { replace: true })
    },
  })

  if (session.data) return <Navigate to="/" replace />
  if (state.isPending) return <Loading />
  if (state.data && !state.data.needed) return <Navigate to="/login" replace />

  function submit(e: FormEvent) {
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
    if (!local) create.mutate({ code: code.trim(), username: name, password })
  }

  const err = create.error
  const exists = isApiError(err, 409)
  const message =
    problem ??
    (!err
      ? undefined
      : isApiError(err, 403)
        ? t('firstRun.wrongCode')
        : exists
          ? t('firstRun.exists')
          : isApiError(err, 429)
            ? t('login.rateLimited')
            : isApiError(err, 400)
              ? err.message
              : errorText(err))

  return (
    <main className="login" id="main">
      <ThemeToggle className="login-theme" />
      <form className="card login-card setup-card" onSubmit={submit}>
        <div className="login-brand">
          <img src="/favicon.svg" alt="" width={48} height={48} />
          <div>
            <h1>{t('firstRun.title')}</h1>
            <p className="muted">{t('firstRun.intro')}</p>
          </div>
        </div>
        <label className="field">
          <span>{t('firstRun.code')}</span>
          <input
            name="code"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            aria-describedby="setup-code-hint"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </label>
        {state.data?.codeFrom === 'log' ? (
          <div className="field-hint" id="setup-code-hint">
            <p>{t('firstRun.codeFromLog')}</p>
            <pre>
              <code>docker compose logs app | grep -i "setup code"</code>
            </pre>
            <p>{t('firstRun.codeFromLogUi')}</p>
          </div>
        ) : (
          <p className="field-hint" id="setup-code-hint">
            {t('firstRun.codeFromEnv')}
          </p>
        )}
        <label className="field">
          <span>{t('login.username')}</span>
          <input
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        <label className="field">
          <span>{t('login.password')}</span>
          <input
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={MIN_PASSWORD}
            aria-describedby="setup-password-hint"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <p className="field-hint" id="setup-password-hint">
          {t('firstRun.passwordHint', { n: MIN_PASSWORD })}
        </p>
        <label className="field">
          <span>{t('firstRun.repeat')}</span>
          <input
            name="repeat"
            type="password"
            autoComplete="new-password"
            required
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
          />
        </label>
        {message ? (
          <p className="form-error" role="alert">
            {message} {exists ? <Link to="/login">{t('login.submit')}</Link> : null}
          </p>
        ) : null}
        <button type="submit" className="button-primary" disabled={create.isPending}>
          {create.isPending ? t('firstRun.submitting') : t('firstRun.submit')}
        </button>
      </form>
    </main>
  )
}
