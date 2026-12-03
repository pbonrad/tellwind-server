import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client.ts'
import type { Boat } from '../api/schema.gen.ts'
import { t } from '../i18n/index.ts'

export function useBoats() {
  return useQuery({
    queryKey: ['boats'],
    queryFn: async ({ signal }) => (await api('listBoats', { signal })).boats,
    // each boat's status drives the online dot in the header
    refetchInterval: 60_000,
  })
}

export const boatName = (boat: Pick<Boat, 'name'> | undefined): string => boat?.name ?? t('boat.unnamed')

const LAST_BOAT = 'tellwind.boat'

/** The boat opened last in this browser, so `/` goes back to it. */
export function rememberBoat(id: string): void {
  try {
    localStorage.setItem(LAST_BOAT, id)
  } catch {
    // storage disabled: start with the first boat
  }
}

/** The boat to open at `/`: the one used last if it still exists, else the first. */
export function pickBoat(boats: Boat[]): Boat | undefined {
  let last: string | null = null
  try {
    last = localStorage.getItem(LAST_BOAT)
  } catch {
    // storage disabled
  }
  return boats.find((b) => b.id === last) ?? boats[0]
}
