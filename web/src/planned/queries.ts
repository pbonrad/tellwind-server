import { useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api, ApiError } from '../api/client.ts'
import { useKept } from '../app/kept.ts'
import { routeWeatherQuery, type RouteWeatherChoice } from './routeWeather.ts'
import { dashboardKey } from '../live/useLiveDashboard.ts'
import type { CourseStart, Destination, DestinationInput, DrawnRoute, OnTheWay, PlannedRoute, PlannedRouteUpdate, RouteLineUpdate, RouteSuggestion, SailTo, WayCorrection } from '../api/schema.gen.ts'
import type { PickedFile } from '../imports/queries.ts'
import { useBoats } from '../app/boats.ts'
import { isMoving } from '../dashboard/values.ts'
import { t } from '../i18n/index.ts'

const keys = {
  all: (boatId: string) => ['routes', boatId] as const,
  list: (boatId: string) => ['routes', boatId, 'list'] as const,
  route: (boatId: string, id: string) => ['routes', boatId, 'route', id] as const,
  history: (boatId: string, id: string) => ['routes', boatId, 'history', id] as const,
  destinations: (boatId: string) => ['destinations', boatId] as const,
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

/** `routeId` null: none to load (a dashboard without a destination). */
export function useRoute(boatId: string, routeId: string | null) {
  return useQuery({
    enabled: routeId !== null,
    queryKey: keys.route(boatId, routeId ?? ''),
    queryFn: ({ signal }) => api('getRoute', { params: { boatId, routeId: routeId! }, signal }),
    // names: a few seconds; bridges and locks (0.22): the server fetches map tiles along the line, a little longer
    refetchInterval: (q) => (q.state.data && beingNamed(q.state.data) ? 5_000 : wayPending(q.state.data?.onTheWay) ? 10_000 : false),
  })
}

/** The tracks that sailed the route, and what it usually takes. */
export function useRouteHistory(boatId: string, routeId: string) {
  return useQuery({
    queryKey: keys.history(boatId, routeId),
    queryFn: ({ signal }) => api('getRouteHistory', { params: { boatId, routeId }, signal }),
  })
}

/**
 * The weather along a route for a choice of direction, departure and speed (0.16). The server fetches the
 * forecast once an hour per route, so other choices are cheap; the answer for "now" is fetched again every 10 min.
 */
export function useRouteWeather(boatId: string, routeId: string, choice: RouteWeatherChoice) {
  const query = routeWeatherQuery(choice)
  return useQuery({
    queryKey: ['routeWeather', boatId, routeId, query],
    queryFn: ({ signal }) => api('getRouteWeather', { params: { boatId, routeId }, query, signal }),
    placeholderData: keepPreviousData,
    staleTime: 10 * 60_000,
    refetchInterval: choice.depart ? false : 10 * 60_000,
    refetchOnWindowFocus: !choice.depart, // the interval skips hidden pages; so also below
    // 503 / 429 / 400 won't change on a quick retry
    retry: (count, err) => count < 1 && !(err instanceof ApiError),
  })
}

/**
 * The weather on the way still ahead (0.28). Asked again with every new fix (`asOf`, about every 5 min): the server
 * works it out from the forecast it holds, so that costs no weather call. The old answer stays until the new one is in
 * (also without internet), for the same destination only.
 */
export function useDestinationWeather(boatId: string, d: Pick<Destination, 'routeId' | 'reverse' | 'asOf'>) {
  const query = useQuery({
    queryKey: ['destinationWeather', boatId, d.routeId, d.reverse, d.asOf],
    queryFn: ({ signal }) => api('getDestinationWeather', { params: { boatId }, signal }),
    staleTime: 10 * 60_000,
    refetchInterval: 10 * 60_000,
    refetchOnWindowFocus: true,
    retry: (count, err) => count < 1 && !(err instanceof ApiError),
  })
  return useKept(['destinationWeather', boatId, d.routeId, d.reverse], query)
}

/**
 * Every whole hour of the forecast as a departure, and the best windows (2026-12-19). Not by departure: stepping or
 * dragging the departure asks nothing new; the list moves on with the hour, so it is fetched again every 10 min.
 */
export function useRouteDepartures(
  boatId: string,
  routeId: string,
  choice: { reverse: boolean; speed: number; daylight: boolean; departDaylight: boolean; enoughWater: boolean; withCurrent: boolean; from?: number },
  enabled = true,
) {
  const query = { reverse: choice.reverse, speed: Math.round(choice.speed * 1e4) / 1e4, daylight: choice.daylight, departDaylight: choice.departDaylight, enoughWater: choice.enoughWater, withCurrent: choice.withCurrent, ...(choice.from ? { from: Math.round(choice.from) } : {}) }
  return useQuery({
    enabled,
    queryKey: ['routeDepartures', boatId, routeId, query],
    queryFn: ({ signal }) => api('getRouteDepartures', { params: { boatId, routeId }, query, signal }),
    placeholderData: keepPreviousData,
    staleTime: 10 * 60_000,
    refetchInterval: 10 * 60_000,
    refetchOnWindowFocus: true,
    retry: (count, err) => count < 1 && !(err instanceof ApiError),
  })
}

/**
 * When there is enough water along a route in the coming week, and its marks at one departure (0.36.0). An error (depths or
 * tides switched off) is final: the route then shows the lowest tide only. The last answer stays while another departure is asked for.
 */
export function useRouteWater(boatId: string, routeId: string, choice: RouteWeatherChoice, enabled: boolean) {
  const query = routeWeatherQuery(choice)
  return useQuery({
    enabled,
    queryKey: ['routeWater', boatId, routeId, query],
    queryFn: ({ signal }) => api('getRouteWater', { params: { boatId, routeId }, query, signal }),
    placeholderData: (last, lastQuery) => (lastQuery?.queryKey[2] === routeId && last?.reverse === query.reverse ? last : undefined),
    staleTime: 10 * 60_000,
    refetchInterval: (q) => (q.state.data?.status === 'pending' ? 10_000 : q.state.error ? false : 10 * 60_000),
    retry: (count, err) => count < 1 && !(err instanceof ApiError),
  })
}

/** When the current is with the boat (0.39), for every departure of the forecast at once: stepping the departure asks nothing new. */
export function useRouteCurrent(boatId: string, routeId: string, choice: { reverse: boolean; speed: number; from?: number }) {
  const { depart: _, ...query } = routeWeatherQuery({ ...choice, depart: null })
  return useQuery({
    queryKey: ['routeCurrent', boatId, routeId, query],
    queryFn: ({ signal }) => api('getRouteCurrent', { params: { boatId, routeId }, query, signal }),
    staleTime: 10 * 60_000,
    refetchInterval: 10 * 60_000,
    refetchOnWindowFocus: true,
    retry: (count, err) => count < 1 && !(err instanceof ApiError),
  })
}

export function invalidateRoutes(client: QueryClient, boatId: string) {
  void client.invalidateQueries({ queryKey: keys.all(boatId) })
  invalidateLegs(client, boatId)
  invalidateDestination(client, boatId)
}

/** Trips show their legs' names and lines, and lose those of a deleted route. */
const invalidateLegs = (client: QueryClient, boatId: string) => void client.invalidateQueries({ queryKey: ['trips', boatId] })

/** The dashboard's stream brings a new destination too; this is quicker, and reaches other pages. */
function invalidateDestination(client: QueryClient, boatId: string) {
  void client.invalidateQueries({ queryKey: keys.destinations(boatId) })
  void client.invalidateQueries({ queryKey: dashboardKey(boatId) })
}

/** What can be the destination from where the boat is now. */
export function useDestinations(boatId: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: keys.destinations(boatId),
    queryFn: async ({ signal }) => (await api('listDestinations', { params: { boatId }, signal })).destinations,
    staleTime: 0, // the boat moves
  })
}

/** Where the boat could go instead under way, and the speed an arrival goes by (2027-01-01). */
export function usePlaces(boatId: string) {
  return useQuery({
    queryKey: [...keys.destinations(boatId), 'places'],
    queryFn: ({ signal }) => api('listPlaces', { params: { boatId }, signal }),
    staleTime: 0, // the boat moves
  })
}

/** A line from the boat as the way to another destination; the route made of it goes again by itself. */
export function useSailTo(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: SailTo) => api('sailTo', { params: { boatId }, body }),
    onSuccess: () => invalidateRoutes(client, boatId),
  })
}

export function useSetDestination(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: DestinationInput) => api('setDestination', { params: { boatId }, body }),
    onSuccess: () => invalidateDestination(client, boatId),
  })
}

export function useRemoveDestination(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api('removeDestination', { params: { boatId } }),
    onSuccess: () => invalidateDestination(client, boatId),
  })
}

/** What the instruments follow, on pages without the dashboard's stream: asked again now and then, often while a command is under way. */
export function useCourse(boatId: string) {
  return useQuery({
    queryKey: dashboardKey(boatId),
    queryFn: ({ signal }) => api('getDashboard', { params: { boatId }, signal }),
    select: (d) => ({ course: d.course, destination: d.destination }),
    refetchInterval: (q) => (q.state.data?.course ? (q.state.data.course.pending ? 2_000 : 30_000) : false),
  })
}

/** Where the boat is bound for, with the distance and ETA (null: nowhere), on a page without the dashboard's stream. */
export function useDestination(boatId: string, enabled = true) {
  return useQuery({
    queryKey: dashboardKey(boatId),
    queryFn: ({ signal }) => api('getDashboard', { params: { boatId }, signal }),
    select: (d) => d.destination,
    enabled,
    refetchOnMount: 'always',
    refetchInterval: 30_000,
  })
}

/** Asks the boat to follow a route; whether it did comes with the dashboard's `course`. */
export function useStartCourse(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: CourseStart) => api('startCourse', { params: { boatId }, body }),
    onSuccess: () => client.invalidateQueries({ queryKey: dashboardKey(boatId) }),
  })
}

export function useStopCourse(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api('stopCourse', { params: { boatId } }),
    onSuccess: () => client.invalidateQueries({ queryKey: dashboardKey(boatId) }),
  })
}

/** The routes in a file and what importing would do with each; nothing is stored. */
export function useRoutesPreview(boatId: string, picked: PickedFile | null) {
  return useQuery({
    queryKey: keys.preview(boatId, picked?.id),
    queryFn: ({ signal }) => api('previewRoutes', { params: { boatId }, body: picked!.file, signal }),
    enabled: picked !== null,
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  })
}

export function useImportRoutes(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ file, destination }: { file: File; destination: boolean }) =>
      api('importRoutes', { params: { boatId }, query: destination ? { destination: 'true' as const } : {}, body: file }),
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

/** A line is checked once nothing has been drawn for this long. */
const CHECK_AFTER_MS = 1000
/** Said only when a check takes longer, so that it does not flash up; with 1.5 s nothing seemed to happen (owner, 2026-12-31). */
const SAY_CHECKING_MS = 300

/** Bridges and locks, or the depths, are still being looked up. */
function wayPending(way: OnTheWay | undefined): boolean {
  return way?.status === 'pending' || way?.depths?.status === 'pending'
}

export interface DrawnWay {
  /** What the line passes, with the harbours at its ends (owner, 2026-12-25). Null: not known. */
  way: OnTheWay | null
  /** `way` is of the line before the last change. */
  stale: boolean
  /** The check is taking a while. */
  checking: boolean
  /** Not checked: the lookup failed, or the line is too long for it. Never mistaken for "no bridges". */
  problem: 'failed' | 'too_long' | null
  /** All that can be said of the line is there, be it nothing. */
  settled: boolean
  retry: () => void
}

/**
 * Bridges, locks, borders and the end harbours along the line being drawn (owner's decisions 2026-12-24); `changed` false: a
 * route as it is saved. `searching`: a suggested route is about to replace the line, so nothing is checked meanwhile, and of
 * the straight line between two points nothing is said at all (owner, 2026-12-25).
 */
export function useDrawnWay(boatId: string, points: Array<[number, number]>, changed: boolean, searching: boolean): DrawnWay {
  const line = useMemo(() => (points.length >= 2 ? JSON.stringify(points) : null), [points])
  const straight = points.length === 2
  const [asked, setAsked] = useState<string | null>(null)
  useEffect(() => {
    if (searching) {
      if (straight) setAsked(null)
      return
    }
    const timer = setTimeout(() => setAsked(line), changed && line ? CHECK_AFTER_MS : 0)
    return () => clearTimeout(timer)
  }, [line, changed, searching, straight])
  const query = useQuery({
    // under `all`: a renamed or removed bridge loads it again
    queryKey: [...keys.all(boatId), 'drawnWay', asked],
    queryFn: ({ signal }) => api('checkDrawnWay', { params: { boatId }, body: { coordinates: JSON.parse(asked!) as number[][] }, signal }),
    enabled: asked !== null && !searching,
    placeholderData: keepPreviousData,
    retry: 1,
    // not done yet: the server goes on from there
    refetchInterval: (q) => (wayPending(q.state.data) ? 1000 : false),
  })
  const data = line !== null && asked !== null ? query.data : undefined
  const way = data && data.status !== 'pending' ? data : null
  const stale = !!way && (asked !== line || query.isPlaceholderData)
  // switched off on the server: nothing to say
  const off = query.error instanceof ApiError && query.error.status === 404
  const failed = line !== null && asked === line && !query.data && query.isError && !off
  const waiting = !searching && line !== null && asked === line && !failed && !off && (!way || stale)
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    if (!waiting) return setChecking(false)
    const timer = setTimeout(() => setChecking(true), SAY_CHECKING_MS)
    return () => clearTimeout(timer)
  }, [waiting])
  return {
    way,
    stale,
    checking: checking && waiting,
    settled: !searching && line !== null && asked === line && !waiting,
    problem: !failed ? null : query.error instanceof ApiError && query.error.code === 'too_long' ? 'too_long' : 'failed',
    retry: () => void query.refetch(),
  }
}

/** How demanding a line from the boat is, left now; `line` null: not settled yet. Without an answer nothing is said of it. */
export function useDrawnLevel(boatId: string, line: number[][] | null) {
  return useQuery({
    enabled: line !== null,
    queryKey: ['drawnLevel', boatId, line],
    queryFn: ({ signal }) => api('rateDrawnLine', { params: { boatId }, body: { coordinates: line! }, signal }),
    select: (a) => a.rating.level,
    staleTime: 10 * 60_000,
    retry: false,
  }).data
}

/** A line drawn on the map as a new route; `copyOf`: drawn from that route. */
export function useDrawRoute(boatId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: DrawnRoute) => api('drawRoute', { params: { boatId }, body }),
    onSuccess: () => invalidateRoutes(client, boatId),
  })
}

/** A route's line, changed on the map. */
export function useChangeLine(boatId: string, routeId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: RouteLineUpdate) => api('changeRouteLine', { params: { boatId, routeId }, body }),
    onSuccess: (route) => {
      client.setQueryData(keys.route(boatId, routeId), route)
      // the forecasts and the water are for the old line, and shown while the new ones load: away with them. Reset, not
      // removed: the page asks for the water while the line is edited too, and would keep the old answer (its marks off the new line)
      for (const key of ['routeWeather', 'routeDepartures', 'routeWater', 'routeCurrent']) void client.resetQueries({ queryKey: [key, boatId, routeId] })
      client.removeQueries({ queryKey: ['destinationWeather', boatId] })
      invalidateRoutes(client, boatId)
    },
  })
}

/** Where the boat is and where it is bound for, asked again now and then: for changing the destination. */
export function useUnderway(boatId: string) {
  return useQuery({
    queryKey: dashboardKey(boatId),
    queryFn: ({ signal }) => api('getDashboard', { params: { boatId }, signal }),
    select: (d) => ({ position: d.latest?.position ?? null, destination: d.destination, moored: !!d.mooring }),
    refetchInterval: 30_000,
  })
}

/** Where the boat was last; undefined while it is asked, null when unknown. */
export function useBoatPosition(boatId: string) {
  const query = useQuery({
    queryKey: dashboardKey(boatId),
    queryFn: ({ signal }) => api('getDashboard', { params: { boatId }, signal }),
    select: (d) => d.latest?.position ?? null,
  })
  return query.isPending ? undefined : (query.data ?? null)
}

export function useUpdateRoute(boatId: string, routeId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: PlannedRouteUpdate) => api('updateRoute', { params: { boatId, routeId }, body }),
    onSuccess: (route) => {
      client.setQueryData(keys.route(boatId, routeId), route)
      void client.invalidateQueries({ queryKey: keys.list(boatId) })
      invalidateLegs(client, boatId)
      invalidateDestination(client, boatId) // it may be the destination
    },
  })
}

/**
 * Renames, removes or restores a bridge or lock on the route's On the way tab, for the whole boat (owner's decisions
 * 2026-12-18): every route and track of the boat may show it, so they all load again.
 */
export function useCorrectRouteWay(boatId: string, routeId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ featureId, change }: { featureId: string; change: WayCorrection }) => api('correctRouteWay', { params: { boatId, routeId, featureId }, body: change }),
    onSuccess: (onTheWay) => {
      client.setQueryData<PlannedRoute>(keys.route(boatId, routeId), (route) => (route ? { ...route, onTheWay } : route))
      void client.invalidateQueries({ queryKey: keys.all(boatId) })
      void client.invalidateQueries({ queryKey: ['tracks', boatId] })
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
      invalidateLegs(client, boatId)
      invalidateDestination(client, boatId) // it may be the destination
    },
  })
}

/**
 * "Marstal is the next destination." while the boat lies still (moored, or offline), "… is the destination."
 * under way: the sentence a route page and the import say once a destination is set.
 */
export function useDestinationSentence(boatId: string, short = false): (place: string) => string {
  const boats = useBoats()
  const state = boats.data?.find((b) => b.id === boatId)?.status.state
  const underway = isMoving(state)
  if (short) return (place) => t(underway ? 'destination.isShort' : 'destination.isNextShort', { place })
  return (place) => t(underway ? 'destination.is' : 'destination.isNext', { place })
}

/**
 * Suggested routes from each place to the next (0.33; more than two: points to pass): one after the other, each from where
 * the one before ended, which may be the nearest water that fits. Ends with the first one without a way. Asks again until
 * the server is done, `signal` ends it.
 */
/** How far a suggestion is: `now` as the server says (null: nothing yet), on leg `leg` of `legs`, by way of the points to pass. */
export interface SearchProgress {
  leg: number
  legs: number
  now: RouteSuggestion['progress']
  /** The way so far, to look at only (owner, 2026-12-31): of the legs done and the one under way. */
  lines: [number, number][][]
}

export function useSuggestRoute(boatId: string) {
  return useMutation({
    mutationFn: async ({ places, signal, onProgress }: { places: [number, number][]; signal: AbortSignal; onProgress?: (progress: SearchProgress) => void }): Promise<RouteSuggestion[]> => {
      const place = ([longitude, latitude]: [number, number]) => ({ latitude, longitude })
      const between = async (from: [number, number], to: [number, number], leg: number): Promise<RouteSuggestion> => {
        for (;;) {
          // the server answers "pending" after 10 s, or as soon as it gets further, by itself: hardly a pause needed
          const found = await api('suggestRoute', { params: { boatId }, body: { from: place(from), to: place(to) }, signal })
          if (found.status !== 'pending') return found
          if (found.progress && !signal.aborted) onProgress?.({ leg, legs, now: found.progress, lines: soFar(found.progress.line) })
          await new Promise((resolve) => setTimeout(resolve, 500))
          signal.throwIfAborted()
        }
      }
      const legs = places.length - 1
      const soFar = (line?: number[][] | null) => [...answers.flatMap((a) => a.routes.slice(0, 1).map((r) => r.coordinates)), ...(line ? [line] : [])] as [number, number][][]
      const answers: RouteSuggestion[] = []
      let from = places[0]!
      for (const [leg, to] of places.slice(1).entries()) {
        onProgress?.({ leg, legs, now: null, lines: soFar() })
        const found = await between(from, to, leg)
        answers.push(found)
        const end = found.routes[0]?.coordinates.at(-1)
        if (!end) break
        from = [end[0]!, end[1]!]
      }
      return answers
    },
  })
}
