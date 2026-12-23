import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client.ts'
import type { SignalKTrack } from '../api/schema.gen.ts'
import { invalidateTracks } from '../tracks/queries.ts'

/** How the file is imported: the time range to keep and the thinning (undefined = the server's choice). */
export interface ImportChoice {
  from?: string
  to?: string
  minInterval?: number
}

/** A file picked for importing; `id` changes with every pick (the same file picked again re-reads it). */
export interface PickedFile {
  id: number
  file: File
}

const keys = {
  list: (boatId: string) => ['imports', boatId] as const,
  signalk: (boatId: string) => ['imports', boatId, 'signalk'] as const,
}

const query = (picked: PickedFile, choice: ImportChoice) => ({
  fileName: picked.file.name,
  ...(choice.from ? { from: choice.from } : {}),
  ...(choice.to ? { to: choice.to } : {}),
  ...(choice.minInterval !== undefined ? { minInterval: choice.minInterval } : {}),
})

export function useImports(boatId: string) {
  return useQuery({
    queryKey: keys.list(boatId),
    queryFn: async ({ signal }) => (await api('listImports', { params: { boatId }, signal })).imports,
  })
}

/** What importing would do; nothing is stored. Re-runs when the range or thinning changes. */
export function useImportPreview(boatId: string, picked: PickedFile | null, choice: ImportChoice) {
  return useQuery({
    queryKey: ['imports', boatId, 'preview', picked?.id, choice.from, choice.to, choice.minInterval],
    queryFn: ({ signal }) =>
      api('previewImport', { params: { boatId }, query: query(picked!, choice), body: picked!.file, signal }),
    enabled: picked !== null,
    placeholderData: keepPreviousData, // keep the last preview on screen while the next one loads
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  })
}

/** Tracks the boat's Signal K recorded (0.29): the last search and what it found; asked again while the boat works on it. */
export function useSignalKTracks(boatId: string) {
  return useQuery({
    queryKey: keys.signalk(boatId),
    queryFn: ({ signal }) => api('getSignalKTracks', { params: { boatId }, signal }),
    refetchInterval: ({ state: { data } }) => (data?.search && !data.search.done ? (data.reachable ? 2000 : 15_000) : false),
  })
}

export function useSearchSignalK(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api('searchSignalKTracks', { params: { boatId } }),
    onSuccess: (data) => client.setQueryData(keys.signalk(boatId), data),
  })
}

export function useImportSignalK(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (tracks: SignalKTrack[]) => api('importSignalKTracks', { params: { boatId }, body: { tracks: tracks.map(({ start, end }) => ({ start, end })) } }),
    onSuccess: () => refresh(client, boatId),
  })
}

/** After an import or undo the server rebuilds tracks in the background: refresh now and once more later. */
function refresh(client: ReturnType<typeof useQueryClient>, boatId: string) {
  void client.invalidateQueries({ queryKey: keys.list(boatId) })
  invalidateTracks(client, boatId)
  setTimeout(() => invalidateTracks(client, boatId), 4000)
}

export function useRunImport(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ picked, choice }: { picked: PickedFile; choice: ImportChoice }) =>
      api('importFile', { params: { boatId }, query: query(picked, choice), body: picked.file }),
    onSuccess: () => refresh(client, boatId),
  })
}

export function useUndoImport(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (importId: string) => api('deleteImport', { params: { boatId, importId } }),
    onSuccess: () => refresh(client, boatId),
  })
}
