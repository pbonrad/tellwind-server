import { useState } from 'react'
import type { ShareLink } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { ShareDialog } from './ShareDialog.tsx'
import type { ShareTarget } from './queries.ts'

/** "Share" in a trip's or track's action bar; outlined in the accent colour while a working link exists. */
export function ShareButton({
  boatId,
  target,
  shares,
  tripEnd,
  alsoIn,
}: {
  boatId: string
  target: ShareTarget
  shares: ShareLink[]
  tripEnd?: string
  /** Shared trips that already show this track (a track's dialog says so). */
  alsoIn?: Array<{ title: string; to: string }>
}) {
  const [open, setOpen] = useState(false)
  const active = shares.some((s) => !s.expired)
  return (
    <>
      <button
        type="button"
        className={`button-secondary${active ? ' share-active' : ''}`}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        title={active ? t('trips.sharedHint') : t('share.button')}
      >
        <Icon name="share" size={18} />
        <span className="button-label">{t('share.button')}</span>
      </button>
      {open ? <ShareDialog boatId={boatId} target={target} shares={shares} tripEnd={tripEnd} alsoIn={alsoIn} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

/** "Shared" next to the dates of a trip or track page while it has a working link. */
export function SharedBadge({ shares }: { shares: ShareLink[] }) {
  return shares.some((s) => !s.expired) ? (
    <span className="badge" title={t('trips.sharedHint')}>
      {t('trips.shared')}
    </span>
  ) : null
}
