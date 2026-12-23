import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api } from '../api/client.ts'
import { choicesOf, type LegChoice } from './legs.ts'
import type { Trip, TripDetail, TripInput, TripUpdate } from '../api/schema.gen.ts'

const keys = {
  all: (boatId: string) => ['trips', boatId] as const,
  list: (boatId: string) => ['trips', boatId, 'list'] as const,
  trip: (boatId: string, id: string) => ['trips', boatId, 'trip', id] as const,
}

/** All trips; a current one grows with each new track: refresh while there is one. */
export function useTrips(boatId: string) {
  return useQuery({
    queryKey: keys.list(boatId),
    queryFn: async ({ signal }) => (await api('listTrips', { params: { boatId }, signal })).trips,
    refetchInterval: (q) => (q.state.data?.some((t) => t.state === 'current') ? 30_000 : false),
  })
}

export function useTrip(boatId: string, tripId: string) {
  return useQuery({
    queryKey: keys.trip(boatId, tripId),
    queryFn: ({ signal }) => api('getTrip', { params: { boatId, tripId }, signal }),
    refetchInterval: (q) => (q.state.data?.state === 'current' ? 30_000 : false),
  })
}

/** Trips are made of tracks: after any change to tracks or trips, every trip view reloads. */
export function invalidateTrips(client: QueryClient, boatId: string) {
  void client.invalidateQueries({ queryKey: keys.all(boatId) })
  void client.invalidateQueries({ queryKey: ['shares', boatId] }) // a deleted trip takes its link along
}

export function useCreateTrip(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: TripInput) => api('createTrip', { params: { boatId }, body }),
    onSuccess: (trip: TripDetail) => {
      client.setQueryData(keys.trip(boatId, trip.id), trip)
      invalidateTrips(client, boatId)
    },
  })
}

export function useUpdateTrip(boatId: string, tripId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: TripUpdate) => api('updateTrip', { params: { boatId, tripId }, body }),
    onSuccess: (trip: TripDetail) => {
      client.setQueryData(keys.trip(boatId, tripId), trip)
      invalidateTrips(client, boatId)
    },
  })
}

function legsSaved(client: QueryClient, boatId: string, trip: TripDetail) {
  client.setQueryData(keys.trip(boatId, trip.id), trip)
  invalidateTrips(client, boatId)
  void client.invalidateQueries({ queryKey: ['destinations', boatId] }) // the next leg is proposed first
}

/** Replaces the planned legs of a trip. */
export function useSetLegs(boatId: string, tripId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (legs: LegChoice[]) => api('setTripLegs', { params: { boatId, tripId }, body: { legs } }),
    onSuccess: (trip: TripDetail) => legsSaved(client, boatId, trip),
  })
}

/** Adds a route to the end of a trip, whatever its legs are by now. */
export function useAppendLeg(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ tripId, leg }: { tripId: string; leg: LegChoice }) => {
      const { legs } = await api('getTrip', { params: { boatId, tripId } })
      return api('setTripLegs', { params: { boatId, tripId }, body: { legs: [...choicesOf(legs), leg] } })
    },
    onSuccess: (trip: TripDetail) => legsSaved(client, boatId, trip),
  })
}

export function useDeleteTrip(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (tripId: string) => api('deleteTrip', { params: { boatId, tripId } }),
    onSuccess: (_r, tripId) => {
      client.removeQueries({ queryKey: keys.trip(boatId, tripId) })
      invalidateTrips(client, boatId)
    },
  })
}

/**
 * Trips with a working share link that contain this track (same rule as the server: the track
 * lies entirely within the trip's [start, end]); visitors of those links already see the track.
 */
export function sharedTripsWith(track: { start: { ts: string }; end: { ts: string } }, trips: Trip[] | undefined): Trip[] {
  const start = Date.parse(track.start.ts)
  const end = Date.parse(track.end.ts)
  return (trips ?? []).filter((trip) => trip.shared && start >= Date.parse(trip.start) && end <= Date.parse(trip.end))
}
