import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useLiveDashboard } from '../live/useLiveDashboard.ts'
import { api } from '../api/client.ts'
import type { Operations } from '../api/schema.gen.ts'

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

/** Boat details (owner): only the given fields change; null clears one. */
export function useUpdateBoatDetails(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: Operations['updateBoatDetails']['body']) => api('updateBoatDetails', { params: { boatId }, body }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['boats'] }),
  })
}

/** Home harbour (owner): the boat's current position, or none. Track ends, status and maps change: everything is reloaded. */
export function useSetHome(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (set: boolean) => (set ? api('setHome', { params: { boatId } }) : api('clearHome', { params: { boatId } })),
    onSuccess: () => void client.invalidateQueries(),
  })
}

/** The home harbour at a point picked on the map (0.15.1, owner): everything is refreshed, like `useSetHome`. */
export function useSetHomeAt(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (point: { latitude: number; longitude: number }) => api('setHome', { params: { boatId }, body: point }),
    onSuccess: () => void client.invalidateQueries(),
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

/**
 * Keeps the settings current while they are open: the boat's live stream (the dashboard's) reports
 * every upload, and then "last online", the Signal K id, the key's "last used", the phones' last
 * fixes and "What the boat sends" are fetched again. So setting up the plugin or a phone shows
 * at once whether data arrives, without reloading the page.
 */
export function useLiveSettings(boatId: string) {
  const client = useQueryClient()
  const { data } = useLiveDashboard(boatId)
  const stamp = data ? `${data.status.lastSeenAt}|${data.latest?.ts}` : undefined
  const seen = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (stamp === undefined) return
    const first = seen.current === undefined
    seen.current = stamp
    if (first) return // just opened: everything was loaded a moment ago
    for (const key of [['boats'], apiKeyKey(boatId), phonesKey(boatId), ['received', boatId], ['batteries', boatId]]) {
      void client.invalidateQueries({ queryKey: key })
    }
  }, [stamp, boatId, client])
}
