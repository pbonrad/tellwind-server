import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client.ts'

const apiKeyKey = (boatId: string) => ['apiKey', boatId] as const

/** Sets up the user's boat (one per user for now). */
export function useCreateBoat() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (name: string) => api('createBoat', { body: { name } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['boats'] }),
  })
}

export function useRenameBoat(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (name: string) => api('updateBoat', { params: { boatId }, body: { name } }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['boats'] })
      void client.invalidateQueries({ queryKey: ['dashboard', boatId] })
    },
  })
}

/** The boat's active API key: prefix and dates only (the key itself is stored hashed). */
export function useApiKey(boatId: string) {
  return useQuery({
    queryKey: apiKeyKey(boatId),
    queryFn: ({ signal }) => api('getApiKey', { params: { boatId }, signal }),
  })
}

/** A new key that replaces every other key of the boat. The result holds the key, shown once. */
export function useGenerateApiKey(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api('generateApiKey', { params: { boatId } }),
    onSuccess: () => client.invalidateQueries({ queryKey: apiKeyKey(boatId) }),
  })
}
