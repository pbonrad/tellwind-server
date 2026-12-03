import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api } from '../api/client.ts'
import type { TripDetail, TripInput, TripUpdate } from '../api/schema.gen.ts'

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
