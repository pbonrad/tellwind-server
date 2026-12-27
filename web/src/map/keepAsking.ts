import { isApiError } from '../api/client.ts'

/**
 * What the map shows on top (tide gauges, currents) has no message when it cannot be had, so it is asked for again by itself: after a
 * minute when too much was asked, sooner while the server is away. Not for answers that stay the same.
 */
export const keepAsking = {
  retry: (failures: number, err: unknown) => (isApiError(err) && err.status < 500 ? err.status === 429 && failures < 3 : failures < 20),
  retryDelay: (_failures: number, err: unknown) => (isApiError(err) && (err.status === 429 || err.status === 503) ? 60_000 : 10_000),
}
