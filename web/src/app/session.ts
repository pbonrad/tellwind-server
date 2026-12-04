import { MutationCache, QueryCache, QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, isApiError } from '../api/client.ts'
import type { LoginRequest, Session } from '../api/schema.gen.ts'

export const SESSION_KEY = ['session'] as const

/**
 * The app's query client. Any 401 means the session is gone (expired, logged out elsewhere):
 * the session query becomes `null`, which sends the app to the login page.
 */
export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (err) => sessionLost(err) }),
    mutationCache: new MutationCache({ onError: (err) => sessionLost(err) }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        // 4xx answers won't change by asking again; network errors and 5xx may
        retry: (failures, err) => !(isApiError(err) && err.status < 500) && failures < 3,
        refetchOnWindowFocus: false,
      },
    },
  })
  function sessionLost(err: unknown) {
    if (isApiError(err, 401) && client.getQueryData(SESSION_KEY)) client.setQueryData(SESSION_KEY, null)
  }
  return client
}

/** The server's rule for new passwords (MIN_PASSWORD_LENGTH in server/src/auth/password.ts). */
export const MIN_PASSWORD = 10

/** The logged-in user, `null` when logged out, `undefined` while loading. */
export function useSession() {
  return useQuery({
    queryKey: SESSION_KEY,
    queryFn: async ({ signal }): Promise<Session | null> => {
      try {
        return await api('currentSession', { signal })
      } catch (err) {
        if (isApiError(err, 401)) return null
        throw err
      }
    },
    staleTime: Infinity,
  })
}

export function useLogin() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: LoginRequest) => api('login', { body }),
    onSuccess: (session) => {
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] })
      client.setQueryData(SESSION_KEY, session)
    },
  })
}

export function useLogout() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api('logout'),
    // also when the request failed: the user wants out of this browser's view
    onSettled: () => {
      client.clear()
      client.setQueryData(SESSION_KEY, null)
    },
  })
}
