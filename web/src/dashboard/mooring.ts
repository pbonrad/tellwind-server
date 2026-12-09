import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '../api/client.ts'
import type { WeatherNow } from '../api/schema.gen.ts'
import { invalidateTracks } from '../tracks/queries.ts'

/** Where the weather comes from: the owner's / crew's boat, or a share link (current trip moored or live). */
export type WeatherSource = { boatId: string } | { token: string }

/** How often the weather is fetched again while the page is open (the server keeps it 10 min). */
const REFRESH_MS = 15 * 60_000

/**
 * The weather where the boat is now and the forecast (moored and, since 0.13, under way): fetched when the page opens,
 * never stored. `place` (rounded position) makes a new fetch when the boat moved elsewhere.
 */
export function useWeatherNow(source: WeatherSource, place: { latitude: number; longitude: number }) {
  const where = `${place.latitude.toFixed(2)},${place.longitude.toFixed(2)}`
  return useQuery<WeatherNow>({
    queryKey: ['weatherNow', 'boatId' in source ? source.boatId : `share:${source.token}`, where],
    queryFn: ({ signal }) =>
      'boatId' in source
        ? api('getWeatherNow', { params: { boatId: source.boatId }, signal })
        : api('getSharedWeatherNow', { params: { token: source.token }, signal }),
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
    // an answer (503: no weather service or it failed; 404) won't change on a quick retry: the next refetch
    retry: (count, err) => count < 1 && !(err instanceof ApiError),
  })
}

/** "Mark as moored" and "Under way again": the dashboard stream brings the change too, this is quicker. */
export function useMooredMark(boatId: string) {
  const client = useQueryClient()
  // the track list and the dashboard: the newest track ended (or goes on again)
  const done = () => invalidateTracks(client, boatId)
  return {
    mark: useMutation({ mutationFn: () => api('markMoored', { params: { boatId } }), onSuccess: done }),
    clear: useMutation({ mutationFn: () => api('clearMoored', { params: { boatId } }), onSuccess: done }),
  }
}
