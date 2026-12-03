import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client.ts'
import type { ShareCreate, ShareLink, ShareUpdate } from '../api/schema.gen.ts'

/** What a link shares: a trip or a single track. */
export type ShareTarget = { tripId: string } | { trackId: string }

/** Links show up in trips and tracks (their `shares`, the trip list's "Shared"): reload both. */
function refresh(client: ReturnType<typeof useQueryClient>, boatId: string) {
  void client.invalidateQueries({ queryKey: ['trips', boatId] })
  void client.invalidateQueries({ queryKey: ['tracks', boatId] })
  void client.invalidateQueries({ queryKey: ['shares', boatId] })
}

/** Every link of a boat with what it shares (the "Shared links" page). */
export function useShares(boatId: string) {
  return useQuery({
    queryKey: ['shares', boatId],
    queryFn: async ({ signal }) => (await api('listShares', { params: { boatId }, signal })).shares,
  })
}

export function useCreateShare(boatId: string, target: ShareTarget) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: ShareCreate): Promise<ShareLink> =>
      'tripId' in target
        ? api('shareTrip', { params: { boatId, tripId: target.tripId }, body })
        : api('shareTrack', { params: { boatId, trackId: target.trackId }, body }),
    onSuccess: () => refresh(client, boatId),
  })
}

export function useUpdateShare(boatId: string, shareId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: ShareUpdate) => api('updateShare', { params: { boatId, shareId }, body }),
    onSuccess: () => refresh(client, boatId),
  })
}

export function useDeleteShare(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (shareId: string) => api('deleteShare', { params: { boatId, shareId } }),
    onSuccess: () => refresh(client, boatId),
  })
}
