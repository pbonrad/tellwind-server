import { isRouteErrorResponse, Link, useRouteError } from 'react-router'
import { isApiError } from '../api/client.ts'
import { t } from '../i18n/index.ts'

export function Loading() {
  return (
    <div className="loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span>{t('app.loading')}</span>
    </div>
  )
}

/** Placeholder for sections built in later steps of phase 6. */
export function ComingSoon({ title }: { title: string }) {
  return (
    <section className="page">
      <h1>{title}</h1>
      <div className="card empty">
        <h2>{t('comingSoon.title')}</h2>
        <p className="muted">{t('comingSoon.text')}</p>
      </div>
    </section>
  )
}

export function NoBoats() {
  return (
    <section className="page">
      <div className="card empty">
        <h1>{t('noBoats.title')}</h1>
        <p>{t('noBoats.text')}</p>
        <pre>
          <code>docker compose exec app node server/dist/cli.js key create &lt;boatId&gt; --name "My boat"</code>
        </pre>
      </div>
    </section>
  )
}

export function NotFound() {
  return (
    <section className="page">
      <div className="card empty">
        <h1>{t('error.title')}</h1>
        <p>{t('error.notFound')}</p>
        <Link to="/">{t('error.backHome')}</Link>
      </div>
    </section>
  )
}

/** Shown in place of a page that failed to load or crashed. */
export function ErrorMessage({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const notFound = isApiError(error, 404) || (isRouteErrorResponse(error) && error.status === 404)
  if (notFound) return <NotFound />
  const text = isApiError(error)
    ? error.message
    : error instanceof TypeError
      ? t('error.offline') // fetch: network down / server unreachable
      : error instanceof Error
        ? error.message
        : String(error)
  return (
    <section className="page">
      <div className="card empty" role="alert">
        <h1>{t('error.title')}</h1>
        <p>{text}</p>
        <p className="actions">
          {onRetry ? (
            <button type="button" className="button-primary" onClick={onRetry}>
              {t('error.retry')}
            </button>
          ) : null}
          <Link to="/">{t('error.backHome')}</Link>
        </p>
      </div>
    </section>
  )
}

/** Router error boundary. */
export function RouteError() {
  const error = useRouteError()
  return (
    <main className="standalone" id="main">
      <ErrorMessage error={error} onRetry={() => window.location.reload()} />
    </main>
  )
}
