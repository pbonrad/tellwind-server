import type { Track } from '../api/schema.gen.ts'
import { formatDistance, formatDuration, formatPercent } from '../format/units.ts'
import { t } from '../i18n/index.ts'

type Engine = NonNullable<Track['engine']>

/** The share sailed, by distance (0…1); null when nothing was covered. */
export function sailedShare(engine: Engine): number | null {
  const total = engine.sailDistance + engine.motorDistance
  return total > 0 ? engine.sailDistance / total : null
}

/** "85 % sailed" for a track card (by distance); nothing without engine detection. */
export function SailedShare({ engine, separator = false }: { engine: Track['engine']; separator?: boolean }) {
  const share = engine ? sailedShare(engine) : null
  if (share === null) return null
  return (
    <span title={t('engine.share', { sailed: formatPercent(share), motored: formatPercent(1 - share) })}>
      {separator ? ' · ' : null}
      {formatPercent(share)} <span className="muted">{t('engine.sailedShort')}</span>
    </span>
  )
}

/**
 * Sailed and motored on a track: a bar split by distance (the motored part dashed like on the
 * map), then distance and time of each. Nothing without engine detection. `brief` (the dashboard, which
 * gives the track's distance and time above): only a line when all of it was one or the other.
 */
export function EngineSplit({ engine, brief = false }: { engine: Track['engine']; brief?: boolean }) {
  if (!engine) return null
  const share = sailedShare(engine)
  if (share === null) return null
  // "all" as the bar's label would round it
  if (brief && (share >= 0.995 || share < 0.005)) {
    const sailed = share >= 0.995
    return (
      <p className="engine-all">
        <span className={`engine-swatch ${sailed ? 'engine-swatch-sailed' : 'engine-swatch-motored'}`} aria-hidden="true" />
        {t(sailed ? 'engine.allSailed' : 'engine.allMotored')}
      </p>
    )
  }
  const label = t('engine.share', { sailed: formatPercent(share), motored: formatPercent(1 - share) })
  return (
    <div className="engine-split">
      <div className="engine-bar" role="img" aria-label={label}>
        {share > 0 ? <span className="engine-bar-sailed" style={{ flexGrow: share }} /> : null}
        {share < 1 ? <span className="engine-bar-motored" style={{ flexGrow: 1 - share }} /> : null}
      </div>
      <dl className="engine-legend">
        <div>
          <dt>
            <span className="engine-swatch engine-swatch-sailed" aria-hidden="true" />
            {t('engine.sailed')}
          </dt>
          <dd>
            {formatDistance(engine.sailDistance)} · {formatDuration(engine.sailSeconds)}
          </dd>
        </div>
        <div>
          <dt>
            <span className="engine-swatch engine-swatch-motored" aria-hidden="true" />
            {t('engine.motored')}
          </dt>
          <dd>
            {formatDistance(engine.motorDistance)} · {formatDuration(engine.motorSeconds)}
          </dd>
        </div>
      </dl>
    </div>
  )
}
