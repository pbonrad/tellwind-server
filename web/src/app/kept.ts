import { useEffect } from 'react'
import { skipToken, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { ApiError } from '../api/client.ts'

/**
 * A query whose key moves on with the boat (its position, its last fix), with the last good answer for the same thing
 * (`what`) until a newer one is there: while the next loads, and for as long as the server can't be reached. Or the
 * forecast and its warnings went just when there was no internet on board (owner's iPad, 2027-01-02). An answer that says
 * no (4xx: no longer under way) ends it.
 */
export function useKept<T>(what: readonly unknown[], query: UseQueryResult<T>) {
  const client = useQueryClient()
  const key = ['kept', ...what]
  const last = useQuery<T>({ queryKey: key, queryFn: skipToken, gcTime: Infinity })
  const fresh = query.isPlaceholderData ? undefined : query.data
  useEffect(() => {
    if (fresh !== undefined) client.setQueryData(key, fresh)
  }, [client, fresh, JSON.stringify(key)]) // eslint-disable-line react-hooks/exhaustive-deps
  const no = query.error instanceof ApiError && query.error.status < 500
  const data = query.data ?? (no ? undefined : last.data)
  return { data, isPending: query.isPending && data === undefined, isError: query.isError, error: query.error, isFetching: query.isFetching, refetch: query.refetch }
}
