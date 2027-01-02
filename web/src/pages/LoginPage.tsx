import { useState, type FormEvent } from 'react'
import { usePageTitle } from '../app/title.ts'
import { Navigate, useNavigate, useSearchParams } from 'react-router'
import { isApiError } from '../api/client.ts'
import { useLogin, useSession } from '../app/session.ts'
import { ThemeToggle } from '../components/ThemeToggle.tsx'
import { useSetupState } from './SetupPage.tsx'
import { t } from '../i18n/index.ts'

/** Only same-app paths: `//evil.example` or `https://…` would leave the app after logging in. */
export function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/'
}

export function LoginPage() {
  usePageTitle(t('login.title'))
  const session = useSession()
  const setup = useSetupState()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const next = safeNext(params.get('next'))
  const login = useLogin(next)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  if (session.data) return <Navigate to={next} replace />
  // first run: no account yet, so there is nothing to log in to
  if (setup.data?.needed) return <Navigate to="/setup" replace />

  function submit(e: FormEvent) {
    e.preventDefault()
    login.mutate({ username: username.trim(), password }, { onSuccess: () => navigate(next, { replace: true }) })
  }

  const error = login.error
  const message = !error
    ? undefined
    : isApiError(error, 401) || isApiError(error, 400)
      ? t('login.failed')
      : isApiError(error, 403)
        ? t('login.deactivated')
        : isApiError(error, 429)
        ? t('login.rateLimited')
        : isApiError(error)
          ? t('login.error', { message: error.message })
          : t('error.offline')

  return (
    <main className="login" id="main">
      <ThemeToggle className="login-theme" />
      <form className="card login-card" onSubmit={submit} noValidate={false}>
        <div className="login-brand">
          <img src="/favicon.svg" alt="" width={48} height={48} />
          <div>
            <h1>{t('app.name')}</h1>
            <p className="muted">{t('app.tagline')}</p>
          </div>
        </div>
        <h2 className="visually-hidden">{t('login.title')}</h2>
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
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {message ? (
          <p className="form-error" role="alert">
            {message}
          </p>
        ) : null}
        <button type="submit" className="button-primary" disabled={login.isPending}>
          {login.isPending ? t('login.submitting') : t('login.submit')}
        </button>
      </form>
    </main>
  )
}
