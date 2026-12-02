import { useEffect, useState } from 'react'
import type { Scheme } from './mapStyle.ts'

const query = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : undefined)

/** The device's light/dark setting, updated when it changes (e.g. at sunset). */
export function useColorScheme(): Scheme {
  const [scheme, setScheme] = useState<Scheme>(() => (query()?.matches ? 'dark' : 'light'))
  useEffect(() => {
    const q = query()
    if (!q) return
    const onChange = () => setScheme(q.matches ? 'dark' : 'light')
    q.addEventListener('change', onChange)
    return () => q.removeEventListener('change', onChange)
  }, [])
  return scheme
}
