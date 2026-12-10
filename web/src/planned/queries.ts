import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api } from '../api/client.ts'
import type { PlannedRoute, PlannedRouteUpdate } from '../api/schema.gen.ts'
import type { PickedFile } from '../imports/queries.ts'

const keys = {
  all: (boatId: string) => ['routes', boatId] as const,
  list: (boatId: string) => ['routes', boatId, 'list'] as const,
  route: (boatId: string, id: string) => ['routes', boatId, 'route', id] as const,
  preview: (boatId: string, id: number | undefined) => ['routes-preview', boatId, id] as const,
}

/** The server names ends in the background (large files, "back to automatic"): look again for a while. */
const NAMING_MS = 2 * 60_000
const beingNamed = (r: PlannedRoute) => (!r.start.place || !r.end.place) && Date.now() - Date.parse(r.updatedAt) < NAMING_MS

export function useRoutes(boatId: string) {
  return useQuery({
    queryKey: keys.list(boatId),
    queryFn: async ({ signal }) => (await api('listRoutes', { params: { boatId }, signal })).routes,
    refetchInterval: (q) => (q.state.data?.some(beingNamed) ? 5_000 : false),
  })
}

export function useRoute(boatId: string, routeId: string) {
  return useQuery({
    queryKey: keys.route(boatId, routeId),
    queryFn: ({ signal }) => api('getRoute', { params: { boatId, routeId }, signal }),
    refetchInterval: (q) => (q.state.data && beingNamed(q.state.data) ? 5_000 : false),
  })
}

export function invalidateRoutes(client: QueryClient, boatId: string) {
  void client.invalidateQueries({ queryKey: keys.all(boatId) })
}

/** The routes in a file and what importing would do with each; nothing is stored. */
export function useRoutesPreview(boatId: string, picked: PickedFile | null) {
  return useQuery({
    queryKey: keys.preview(boatId, picked?.id),
    queryFn: async ({ signal }) =>
      (await api('previewRoutes', { params: { boatId }, query: { fileName: picked!.file.name }, body: picked!.file, signal })).routes,
    enabled: picked !== null,
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  })
}

export function useImportRoutes(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (file: File) => (await api('importRoutes', { params: { boatId }, query: { fileName: file.name }, body: file })).routes,
    onSuccess: () => invalidateRoutes(client, boatId),
  })
}

export function useRouteFromTrack(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (trackId: string) => api('routeFromTrack', { params: { boatId }, body: { trackId } }),
    onSuccess: () => invalidateRoutes(client, boatId),
  })
}

export function useUpdateRoute(boatId: string, routeId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: PlannedRouteUpdate) => api('updateRoute', { params: { boatId, routeId }, body }),
    onSuccess: (route) => {
      client.setQueryData(keys.route(boatId, routeId), route)
      void client.invalidateQueries({ queryKey: keys.list(boatId) })
    },
  })
}

export function useDeleteRoute(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (routeId: string) => api('deleteRoute', { params: { boatId, routeId } }),
    onSuccess: (_r, routeId) => {
      client.removeQueries({ queryKey: keys.route(boatId, routeId) })
      void client.invalidateQueries({ queryKey: keys.list(boatId) })
    },
  })
}
