import { keepPreviousData, type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client.ts'
import type { TrackDetail, TrackUpdate, WayCorrection } from '../api/schema.gen.ts'

/** The browser's time zone: months and the TXT logbook are cut in it. */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

/** [start, end) of a month in the browser's time zone, as ISO instants. */
export function monthRange(year: number, month: number): { from: string; to: string } {
  return { from: new Date(year, month - 1, 1).toISOString(), to: new Date(year, month, 1).toISOString() }
}

const keys = {
  all: (boatId: string) => ['tracks', boatId] as const,
  months: (boatId: string) => ['tracks', boatId, 'months'] as const,
  month: (boatId: string, year: number, month: number) => ['tracks', boatId, 'month', year, month] as const,
  search: (boatId: string, q: string) => ['tracks', boatId, 'search', q] as const,
  track: (boatId: string, id: string) => ['tracks', boatId, 'track', id] as const,
  records: (boatId: string, id: string) => ['tracks', boatId, 'records', id] as const,
}

/** Every snapshot of a finished track, for the replay (it does not change, so it is loaded once). */
export function useTrackRecords(boatId: string, trackId: string) {
  return useQuery({
    queryKey: keys.records(boatId, trackId),
    queryFn: async ({ signal }) => (await api('getTrackRecords', { params: { boatId, trackId }, signal })).records,
    staleTime: Infinity,
  })
}

export function useTrackMonths(boatId: string) {
  return useQuery({
    queryKey: keys.months(boatId),
    queryFn: async ({ signal }) => (await api('listTrackMonths', { params: { boatId }, query: { tz: browserTimeZone() }, signal })).months,
    refetchInterval: 60_000, // a new track may start while the page is open
  })
}

export function useMonthTracks(boatId: string, year: number, month: number, enabled: boolean) {
  return useQuery({
    queryKey: keys.month(boatId, year, month),
    queryFn: async ({ signal }) => (await api('listTracks', { params: { boatId }, query: monthRange(year, month), signal })).tracks,
    enabled,
    // a track still being sailed grows: refresh while one is in the list
    refetchInterval: (q) => (q.state.data?.some((t) => !t.ended) ? 30_000 : false),
  })
}

/** Tracks that started or ended at a place matching `q` (at least two characters, else disabled). */
export function useTrackSearch(boatId: string, q: string) {
  return useQuery({
    queryKey: keys.search(boatId, q),
    queryFn: async ({ signal }) => (await api('searchTracks', { params: { boatId }, query: { q }, signal })).tracks,
    enabled: q.length >= 2,
    placeholderData: keepPreviousData, // typing on keeps the last result, dimmed
  })
}

export function useTrack(boatId: string, trackId: string) {
  return useQuery({
    queryKey: keys.track(boatId, trackId),
    queryFn: ({ signal }) => api('getTrack', { params: { boatId, trackId }, signal }),
    refetchInterval: (q) => (q.state.data && !q.state.data.ended ? 30_000 : false),
  })
}

/** After an edit: every track list, the track pages, the trips and the dashboard of this boat reload. */
export function invalidateTracks(client: QueryClient, boatId: string) {
  void client.invalidateQueries({ queryKey: keys.all(boatId) })
  void client.invalidateQueries({ queryKey: ['dashboard', boatId] })
  void client.invalidateQueries({ queryKey: ['series', boatId] })
  void client.invalidateQueries({ queryKey: ['trips', boatId] }) // trips are made of tracks
  void client.invalidateQueries({ queryKey: ['shares', boatId] }) // links follow merges and deletes
  void client.invalidateQueries({ queryKey: ['stats', boatId] })
}

export function useUpdateTrack(boatId: string, trackId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: TrackUpdate) => api('updateTrack', { params: { boatId, trackId }, body }),
    onSuccess: (track: TrackDetail, body) => {
      client.setQueryData(keys.track(boatId, trackId), track)
      invalidateTracks(client, boatId)
      // back to automatic: the server looks the name up again in the background (worker, ≤ 1 min)
      if (body.startPlace === null || body.endPlace === null) {
        for (const ms of [1_500, 5_000, 20_000, 45_000, 75_000]) setTimeout(() => invalidateTracks(client, boatId), ms)
      }
    },
  })
}

/** Renames, removes or restores a bridge or lock the track passed, for the whole boat: its routes and tracks load again. */
export function useCorrectTrackWay(boatId: string, trackId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ featureId, change }: { featureId: string; change: WayCorrection }) => api('correctTrackWay', { params: { boatId, trackId, featureId }, body: change }),
    onSuccess: (onTheWay) => {
      client.setQueryData<TrackDetail>(keys.track(boatId, trackId), (track) => (track ? { ...track, onTheWay } : track))
      void client.invalidateQueries({ queryKey: keys.all(boatId) })
      void client.invalidateQueries({ queryKey: ['routes', boatId] })
    },
  })
}

export function useDeleteTrack(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (trackId: string) => api('deleteTrack', { params: { boatId, trackId } }),
    onSuccess: (_r, trackId) => {
      client.removeQueries({ queryKey: keys.track(boatId, trackId) })
      invalidateTracks(client, boatId)
    },
  })
}

export function useMergeTracks(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (trackIds: string[]) => api('mergeTracks', { params: { boatId }, body: { trackIds } }),
    onSuccess: (merged: TrackDetail, trackIds) => {
      for (const id of trackIds) if (id !== merged.id) client.removeQueries({ queryKey: keys.track(boatId, id) })
      client.setQueryData(keys.track(boatId, merged.id), merged)
      invalidateTracks(client, boatId)
    },
  })
}

/** Trims a track (new start and/or end); the cut-off parts are hidden. */
export function useTrimTrack(boatId: string, trackId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: { start?: string; end?: string }) => api('trimTrack', { params: { boatId, trackId }, body }),
    onSuccess: (track: TrackDetail) => {
      client.setQueryData(keys.track(boatId, trackId), track)
      client.removeQueries({ queryKey: keys.records(boatId, trackId) })
      invalidateTracks(client, boatId)
    },
  })
}

/** Splits a track in two; the result holds both ids, the first being this track's. */
export function useSplitTrack(boatId: string, trackId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (at: string) => api('splitTrack', { params: { boatId, trackId }, body: { at } }),
    onSuccess: () => {
      client.removeQueries({ queryKey: keys.track(boatId, trackId) })
      client.removeQueries({ queryKey: keys.records(boatId, trackId) })
      invalidateTracks(client, boatId)
    },
  })
}

/**
 * A track's weather like a route's (0.20): level, alerts, topics; the owner's track or one behind a share link.
 * Keyed by the track's end, so a track under way is asked again as it grows; a finished one does not change.
 */
export function useTrackWeather(source: { boatId: string } | { token: string }, trackId: string, end: string) {
  return useQuery({
    queryKey: 'boatId' in source ? ['trackWeather', source.boatId, trackId, end] : ['shared', source.token, 'trackWeather', trackId, end],
    queryFn: ({ signal }) =>
      'boatId' in source
        ? api('getTrackWeather', { params: { boatId: source.boatId, trackId }, signal })
        : api('getSharedTrackWeather', { params: { token: source.token, trackId }, signal }),
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  })
}
