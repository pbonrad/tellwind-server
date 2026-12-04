import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '../api/client.ts'
import { browserTimeZone } from '../tracks/queries.ts'

/** A year, or `null` = all years. Years, months and days are cut in the browser's time zone. */
export function useStats(boatId: string, year: number | null) {
  const tz = browserTimeZone()
  return useQuery({
    // under ['stats', boatId]: invalidateTracks refreshes it after edits and imports
    queryKey: ['stats', boatId, year ?? 'all', tz],
    queryFn: ({ signal }) => api('getStats', { params: { boatId }, query: { tz, ...(year === null ? {} : { year: String(year) }) }, signal }),
    placeholderData: keepPreviousData, // another year keeps the page in place while loading
    staleTime: 60_000,
  })
}
