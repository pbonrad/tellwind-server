import { isRouteErrorResponse, Link, useRouteError } from 'react-router'
import { usePageTitle } from '../app/title.ts'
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

/**
 * A list page while it loads: its title and grey cards in the shape of the list's cards, so the
 * page doesn't jump when the data arrives. `title` omitted: the cards only (inside a page).
 */
export function ListSkeleton({ title, rows = 4 }: { title?: string; rows?: number }) {
  const cards = (
    <div className="skeleton-list" role="status" aria-live="polite">
      <span className="visually-hidden">{t('app.loading')}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-card" aria-hidden="true">
          <span className="skeleton-thumb" />
          <span className="skeleton-lines">
            <span className="skeleton-line" style={{ inlineSize: `${60 - (i % 3) * 10}%` }} />
            <span className="skeleton-line skeleton-line-short" />
            <span className="skeleton-line" style={{ inlineSize: `${45 + (i % 2) * 15}%` }} />
          </span>
        </div>
      ))}
    </div>
  )
  if (!title) return cards
  return (
    <section className="page tracks-page">
      <div className="page-head">
        <h1>{title}</h1>
      </div>
      {cards}
    </section>
  )
}

export function NotFound() {
  usePageTitle(t('error.pageNotFound'))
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
/**
 * Whether a page should show its error instead of its content: only when nothing was loaded yet,
 * or the thing is gone (404). A failed reload (connection lost, server restarting) keeps the data
 * on screen; the connection banner says what is going on.
 */
export const showError = (q: { isError: boolean; data: unknown; error: unknown }): boolean =>
  q.isError && (q.data === undefined || isApiError(q.error, 404))

/** What went wrong, in words: unreachable, server trouble, or the server's own message. */
export function errorText(error: unknown): string {
  if (isApiError(error)) return error.status >= 500 ? t('error.server') : error.message
  if (error instanceof TypeError) return t('error.offline') // fetch: network down / server unreachable
  return error instanceof Error ? error.message : String(error)
}

export function ErrorMessage({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const notFound = isApiError(error, 404) || (isRouteErrorResponse(error) && error.status === 404)
  if (notFound) return <NotFound />
  const text = errorText(error)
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
