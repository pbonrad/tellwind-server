import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client.ts'

const crewKey = (boatId: string) => ['crew', boatId] as const

/** The boat's crew and open invites (owner only). */
export function useCrew(boatId: string) {
  return useQuery({
    queryKey: crewKey(boatId),
    queryFn: ({ signal }) => api('getCrew', { params: { boatId }, signal }),
  })
}

/** Changes to the crew refresh its list (and, with `shares`, the share links a member's leaving deleted). */
function useCrewMutation<V, R>(boatId: string, fn: (v: V) => Promise<R>, shares = false) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: crewKey(boatId) })
      if (!shares) return
      for (const key of ['shares', 'trips', 'tracks']) void client.invalidateQueries({ queryKey: [key, boatId] })
    },
  })
}

/** A new invite; the result holds its link, shown once. */
export const useCreateInvite = (boatId: string) =>
  useCrewMutation(boatId, (note: string) => api('createInvite', { params: { boatId }, body: note ? { note } : {} }))

export const useDeleteInvite = (boatId: string) =>
  useCrewMutation(boatId, (inviteId: string) => api('deleteInvite', { params: { boatId, inviteId } }))

export const useSetCrewActive = (boatId: string) =>
  useCrewMutation(boatId, (v: { userId: string; active: boolean }) =>
    api('updateCrewMember', { params: { boatId, userId: v.userId }, body: { active: v.active } }),
    true,
  )

export const useRemoveCrew = (boatId: string) =>
  useCrewMutation(boatId, (userId: string) => api('removeCrewMember', { params: { boatId, userId } }), true)
