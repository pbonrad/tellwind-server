import { useEffect, type ReactNode } from 'react'
import { Navigate, Outlet, useLocation, useParams, type RouteObject } from 'react-router'
import { AppShell } from '../components/AppShell.tsx'
import { t } from '../i18n/index.ts'
import { DashboardPage } from '../dashboard/DashboardPage.tsx'
import { ImportsPage } from '../imports/ImportsPage.tsx'
import { LoginPage } from '../pages/LoginPage.tsx'
import { SetupPage } from '../pages/SetupPage.tsx'
import { InvitePage } from '../pages/InvitePage.tsx'
import { ErrorMessage, Loading, NotFound, RouteError, showError } from '../pages/misc.tsx'
import { SettingsPage } from '../settings/SettingsPage.tsx'
import { CrewPage } from '../crew/CrewPage.tsx'
import { SharesPage } from '../shares/SharesPage.tsx'
import { SharePage } from '../pages/SharePage.tsx'
import { SharedTrackPage } from '../pages/SharedTrackPage.tsx'
import { TrackPage } from '../tracks/TrackPage.tsx'
import { ReplayPage } from '../replay/ReplayPage.tsx'
import { TrackEditPage } from '../tracks/TrackEditPage.tsx'
import { TracksPage } from '../tracks/TracksPage.tsx'
import { DrawRoutePage } from '../planned/DrawRoutePage.tsx'
import { RoutePage } from '../planned/RoutePage.tsx'
import { SailToPage } from '../planned/SailTo.tsx'
import { RoutesPage } from '../planned/RoutesPage.tsx'
import { TripPage } from '../trips/TripPage.tsx'
import { StatsPage } from '../stats/StatsPage.tsx'
import { TripsPage } from '../trips/TripsPage.tsx'
import { pickBoat, rememberBoat, useBoats } from './boats.ts'
import { useSession } from './session.ts'
import { applyUnits } from '../format/units.ts'

/**
 * URLs of the web app. The server answers every non-API path with index.html, so these work
 * when opened directly. `/share/{token}` is the public page behind a share link (the server
 * builds these URLs; keep them in sync with `shareDto` in server/src/shares/shares.ts).
 */
export const routes: RouteObject[] = [
  {
    errorElement: <RouteError />,
    children: [
      { path: '/login', element: <LoginPage /> },
      { path: '/setup', element: <SetupPage /> },
      // the server builds these URLs (createInvite in server/src/api/routes.ts)
      { path: '/invite/:token', element: <InvitePage /> },
      { path: '/share/:token', element: <SharePage /> },
      { path: '/share/:token/tracks/:trackId', element: <SharedTrackPage /> },
      {
        element: <RequireSession />,
        children: [
          { path: '/settings', element: <SettingsPage /> },
          {
            element: <RequireBoat />,
            children: [
              { path: '/', element: <Home /> },
              { path: '/shares', element: <SharesRoute /> },
              {
                path: '/boats/:boatId',
                element: <BoatFrame />,
                children: [
                  { index: true, element: <DashboardPage /> },
                  { path: 'tracks', element: <TracksPage /> },
                  { path: 'tracks/:trackId', element: <TrackPage /> },
                  { path: 'tracks/:trackId/replay', element: <ReplayPage /> },
                  { path: 'tracks/:trackId/edit', element: <TrackEditPage /> },
                  { path: 'sail', element: <SailToPage /> },
                  { path: 'routes', element: <RoutesPage /> },
                  { path: 'routes/new', element: <DrawRoutePage /> },
                  { path: 'routes/:routeId', element: <RoutePage /> },
                  { path: 'trips', element: <TripsPage /> },
                  { path: 'trips/:tripId', element: <TripPage /> },
                  { path: 'stats', element: <StatsPage /> },
                  { path: 'imports', element: <ImportsPage /> },
                  { path: 'crew', element: <CrewPage /> },
                  { path: '*', element: <NotFound /> },
                ],
              },
              { path: '*', element: <Frame><NotFound /></Frame> },
            ],
          },
        ],
      },
    ],
  },
]

/** Logged-in pages: sends visitors without a session to the login page (and back afterwards). */
function RequireSession() {
  const session = useSession()
  const location = useLocation()
  if (session.isPending) return <Loading />
  if (showError(session) || session.data === undefined) return <ErrorMessage error={session.error} onRetry={() => void session.refetch()} />
  if (!session.data) {
    const next = location.pathname + location.search
    return <Navigate to={next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`} replace />
  }
  // the user's units, set before any page below formats a value (a share page may have set the owner's)
  applyUnits(session.data.user.units)
  return <Outlet />
}

/**
 * Everything but the settings needs a boat: a user without one is sent to `/settings` to set
 * it up first.
 */
function RequireBoat() {
  const boats = useBoats()
  if (boats.isPending) return <Loading />
  if (showError(boats) || boats.data === undefined) return <Frame><ErrorMessage error={boats.error} onRetry={() => void boats.refetch()} /></Frame>
  if (boats.data.length === 0) return <Navigate to="/settings" replace />
  return <Outlet />
}

/** Frame without a boat (unknown URLs). */
function Frame({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>
}

/** `/shares`: the links of all the user's boats, in the frame of the boat used last. */
function SharesRoute() {
  const boats = useBoats()
  if (boats.isPending) return <Loading />
  if (showError(boats) || boats.data === undefined) return <Frame><ErrorMessage error={boats.error} onRetry={() => void boats.refetch()} /></Frame>
  const boat = pickBoat(boats.data)
  return (
    <AppShell {...(boat ? { boat, boats: boats.data } : {})}>
      <SharesPage boats={boats.data} />
    </AppShell>
  )
}

/** `/`: opens the boat used last (or the first one). */
function Home() {
  const boats = useBoats()
  if (boats.isPending) return <Loading />
  if (showError(boats) || boats.data === undefined) return <Frame><ErrorMessage error={boats.error} onRetry={() => void boats.refetch()} /></Frame>
  const boat = pickBoat(boats.data)
  if (!boat) return <Navigate to="/settings" replace />
  return <Navigate to={`/boats/${encodeURIComponent(boat.id)}`} replace />
}

/** `/boats/{boatId}/…`: the app frame for one boat. */
function BoatFrame() {
  const { boatId } = useParams()
  const boats = useBoats()
  const boat = boats.data?.find((b) => b.id === boatId)
  useEffect(() => {
    if (boat) rememberBoat(boat.id)
  }, [boat])
  if (boats.isPending) return <Loading />
  if (showError(boats) || boats.data === undefined) return <Frame><ErrorMessage error={boats.error} onRetry={() => void boats.refetch()} /></Frame>
  if (!boat) return <Frame><NotFound /></Frame>
  return (
    <AppShell boat={boat} boats={boats.data}>
      <Outlet context={boat} />
    </AppShell>
  )
}
