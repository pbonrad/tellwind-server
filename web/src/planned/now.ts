import { useEffect, useState } from 'react'

/** The time now, to the minute, for the departure while it says "now". */
export function useNowMinute(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(id)
  }, [])
  return now
}
