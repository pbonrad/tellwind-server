import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useConnection } from '../app/connection.ts'
import { t } from '../i18n/index.ts'
import { Icon } from './Icon.tsx'

/** While the server is unreachable, ask again this often (back online is noticed by the browser). */
const RETRY_MS = 20_000

/**
 * A bar under the top bar while the connection is gone: the page keeps what it loaded and says so.
 * Offline: the queries resume by themselves when the device is back online. Unreachable: they are
 * retried every 20 s, or at once with "Try again".
 */
export function ConnectionBanner() {
  const connection = useConnection()
  const client = useQueryClient()
  const retry = () => void client.refetchQueries({ type: 'active' })
  useEffect(() => {
    if (connection !== 'unreachable') return
    const timer = setInterval(() => void client.refetchQueries({ type: 'active' }), RETRY_MS)
    return () => clearInterval(timer)
  }, [connection, client])
  if (connection === 'ok') return null
  return (
    <div className="connection-banner" role="status">
      <Icon name="info" size={18} />
      <p>
        <strong>{connection === 'offline' ? t('connection.offline') : t('connection.unreachable')}</strong>{' '}
        {t('connection.kept')}
      </p>
      {connection === 'unreachable' ? (
        <button type="button" className="button-quiet" onClick={retry}>
          {t('error.retry')}
        </button>
      ) : null}
    </div>
  )
}
