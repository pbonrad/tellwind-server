import { useOutletContext } from 'react-router'
import type { Boat } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { t } from '../i18n/index.ts'

/** Placeholder until step 2 (live map, status, sailing data, weather). */
export function DashboardPage() {
  const boat = useOutletContext<Boat>()
  return (
    <section className="page">
      <h1>{boatName(boat)}</h1>
      <div className="card empty">
        <h2>{t('comingSoon.title')}</h2>
        <p className="muted">{t('comingSoon.text')}</p>
      </div>
    </section>
  )
}
