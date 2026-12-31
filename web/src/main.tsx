import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { routes } from './app/routes.tsx'
import { createQueryClient } from './app/session.ts'
import { initTheme } from './app/theme.ts'
import { watchForUpdates } from './app/update.ts'
import { i18n } from './i18n/index.ts'
import './styles/theme.css'
import './styles/app.css'
import './styles/dashboard.css'
import './styles/tracks.css'
import './styles/settings.css'
import './styles/trips.css'
import './styles/routes.css'
import './styles/stats.css'
import './styles/touch.css'

document.documentElement.lang = i18n.language
initTheme()

const router = createBrowserRouter(routes)
const queryClient = createQueryClient()
watchForUpdates(queryClient)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
