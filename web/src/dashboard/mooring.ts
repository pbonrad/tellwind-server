import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '../api/client.ts'
import type { WeatherNow } from '../api/schema.gen.ts'
import { invalidateTracks } from '../tracks/queries.ts'

/**
 * Where the weather comes from: the owner's / crew's boat, a share link (current trip moored or live), or a point
 * picked on an owner's / crew's map (0.15.1: `at`, the weather there instead of at the boat).
 */
export type WeatherSource = { boatId: string; at?: undefined } | { boatId: string; at: { latitude: number; longitude: number } } | { token: string }

const weatherNow = (source: WeatherSource, signal: AbortSignal): Promise<WeatherNow> =>
  'token' in source
    ? api('getSharedWeatherNow', { params: { token: source.token }, signal })
    : source.at
      ? api('getWeatherAt', { params: { boatId: source.boatId }, query: { lat: source.at.latitude, lon: source.at.longitude }, signal })
      : api('getWeatherNow', { params: { boatId: source.boatId }, signal })

/** How often the weather is fetched again while the page is open (the server keeps it 10 min). */
const REFRESH_MS = 15 * 60_000

/**
 * The weather where the boat is now and the forecast (moored and, since 0.13, under way): fetched when the page opens,
 * never stored. `place` (rounded position) makes a new fetch when the boat moved elsewhere (or another point was picked).
 */
export function useWeatherNow(source: WeatherSource, place: { latitude: number; longitude: number }) {
  const where = `${place.latitude.toFixed(2)},${place.longitude.toFixed(2)}`
  return useQuery<WeatherNow>({
    // a picked point: its own key, so it never stands in for the boat's weather (which has warnings and the observed trend)
    queryKey: ['token' in source ? 'weatherNow' : source.at ? 'weatherAt' : 'weatherNow', 'token' in source ? `share:${source.token}` : source.boatId, where],
    queryFn: ({ signal }) => weatherNow(source, signal),
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
    // the interval skips hidden pages: back after a while, old weather is fetched again at once
    refetchOnWindowFocus: true,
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
