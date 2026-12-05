import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client.ts'

const apiKeyKey = (boatId: string) => ['apiKey', boatId] as const

/**
 * Changes the user's password. The server ends every session of the user and sets a new cookie
 * for this browser, so this page stays logged in.
 */
export function useChangePassword() {
  return useMutation({
    mutationFn: (body: { currentPassword: string; newPassword: string }) => api('changePassword', { body }),
  })
}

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

/** Which source the boat records with (owner): the plugin or phones. */
export function useSetSource(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (source: 'signalk' | 'phone') => api('setBoatSource', { params: { boatId }, body: { source } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['boats'] }),
  })
}

const phonesKey = (boatId: string) => ['phones', boatId] as const

/** The boat's phones; refreshed every minute while shown (last position). */
export function usePhones(boatId: string) {
  return useQuery({
    queryKey: phonesKey(boatId),
    queryFn: ({ signal }) => api('listPhones', { params: { boatId }, signal }),
    refetchInterval: 60_000,
  })
}

/** Connects one of the user's phones; the result holds its key, shown once. */
export function useAddPhone(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: { name: string; app: 'traccar' | 'owntracks' }) => api('addPhone', { params: { boatId }, body }),
    onSuccess: () => client.invalidateQueries({ queryKey: phonesKey(boatId) }),
  })
}

export function useRemovePhone(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (phoneId: string) => api('removePhone', { params: { boatId, phoneId } }),
    onSuccess: () => client.invalidateQueries({ queryKey: phonesKey(boatId) }),
  })
}

/** The batteries the boat reports, with their newest voltage (choices for engine detection). */
/** Which values the boat sends, from its newest uploads ("What the boat sends"). */
export function useReceived(boatId: string) {
  return useQuery({
    queryKey: ['received', boatId],
    queryFn: ({ signal }) => api('listReceived', { params: { boatId }, signal }),
  })
}

export function useBatteries(boatId: string) {
  return useQuery({
    queryKey: ['batteries', boatId],
    queryFn: ({ signal }) => api('listBatteries', { params: { boatId }, signal }),
  })
}

/**
 * Engine detection (owner): a battery and a threshold in V, or null = off. Every track's
 * sailed/motored split depends on it, so tracks, trips and the dashboard are reloaded.
 */
export function useSetEngine(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (engine: { battery: string; threshold: number } | null) =>
      engine ? api('setEngineDetection', { params: { boatId }, body: engine }) : api('clearEngineDetection', { params: { boatId } }),
    onSuccess: () => {
      for (const key of ['boats', 'tracks', 'trips', 'dashboard', 'stats']) void client.invalidateQueries({ queryKey: key === 'boats' ? [key] : [key, boatId] })
    },
  })
}
