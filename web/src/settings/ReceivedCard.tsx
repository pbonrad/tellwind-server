import { useId, type ReactNode } from 'react'
import type { Boat } from '../api/schema.gen.ts'
import { batteryName, central } from '../dashboard/values.ts'
import { formatDateTime } from '../format/time.ts'
import { format, type Quantity } from '../format/units.ts'
import { t, type MessageKey } from '../i18n/index.ts'
import { errorText, Loading } from '../pages/misc.tsx'
import { useReceived } from './queries.ts'

type Received = { path: string; records: number; lastSeen: string; latest: unknown }

/** A value the plugin records: its name, how to show it, and what a boat needs to send it. */
interface Known {
  path: string
  name: MessageKey
  /** null: shown as "received" (the position). */
  quantity: Quantity | null
  /** Shown when it is missing; a function sees what else arrives. */
  hint?: MessageKey | ((has: (path: string) => boolean) => MessageKey | null)
}

const WIND_INSTRUMENT: Known['hint'] = 'received.hint.wind'
// true wind: the plugin calculates it from the apparent wind since 0.3.0
const TRUE_WIND: Known['hint'] = (has) => (has('environment.wind.angleApparent') ? 'received.hint.trueWind' : 'received.hint.wind')

const GROUPS: Array<{ title: MessageKey; note?: MessageKey; values: Known[] }> = [
  {
    title: 'received.group.navigation',
    values: [
      { path: 'navigation.position', name: 'received.position', quantity: null, hint: 'received.hint.gps' },
      { path: 'navigation.speedOverGround', name: 'received.sog', quantity: 'speed', hint: 'received.hint.gps' },
      { path: 'navigation.courseOverGroundTrue', name: 'received.cog', quantity: 'bearing', hint: 'received.hint.gps' },
      { path: 'navigation.speedThroughWater', name: 'received.stw', quantity: 'speed', hint: 'received.hint.log' },
      {
        path: 'navigation.headingTrue',
        name: 'received.headingTrue',
        quantity: 'bearing',
        hint: (has) => (has('navigation.headingMagnetic') ? null : 'received.hint.heading'),
      },
      { path: 'navigation.headingMagnetic', name: 'received.headingMagnetic', quantity: 'bearing' },
    ],
  },
  {
    title: 'received.group.wind',
    values: [
      { path: 'environment.wind.angleApparent', name: 'received.awa', quantity: 'angle', hint: WIND_INSTRUMENT },
      { path: 'environment.wind.speedApparent', name: 'received.aws', quantity: 'windSpeed', hint: WIND_INSTRUMENT },
      { path: 'environment.wind.angleTrueWater', name: 'received.twa', quantity: 'angle', hint: TRUE_WIND },
      { path: 'environment.wind.speedTrue', name: 'received.tws', quantity: 'windSpeed', hint: TRUE_WIND },
      {
        path: 'environment.wind.directionTrue',
        name: 'received.twd',
        quantity: 'bearing',
        hint: (has) =>
          !has('environment.wind.angleTrueWater') && !has('environment.wind.angleApparent')
            ? 'received.hint.wind'
            : has('navigation.headingTrue') || has('navigation.headingMagnetic')
              ? 'received.hint.trueWind'
              : 'received.hint.heading',
      },
    ],
  },
  {
    title: 'received.group.depth',
    note: 'received.depthNote',
    values: [
      { path: 'environment.depth.belowTransducer', name: 'received.depthTransducer', quantity: 'depth', hint: 'received.hint.depth' },
      { path: 'environment.depth.belowSurface', name: 'received.depthSurface', quantity: 'depth' },
      { path: 'environment.depth.belowKeel', name: 'received.depthKeel', quantity: 'depth' },
    ],
  },
  {
    title: 'received.group.motion',
    values: [
      { path: 'navigation.attitude.roll', name: 'received.heel', quantity: 'angle', hint: 'received.hint.attitude' },
      { path: 'navigation.attitude.pitch', name: 'received.pitch', quantity: 'angle', hint: 'received.hint.attitude' },
    ],
  },
]

const KNOWN_PATHS = new Set(GROUPS.flatMap((g) => g.values.map((v) => v.path)))
const BATTERY = /^electrical\.batteries\.([^.]+)\.(voltage|current|capacity\.stateOfCharge)$/

/**
 * "What the boat sends" (Settings, Signal K boats, owner and crew): every value the plugin
 * records, with the newest reading or "not received" and what it takes to get it, from the
 * boat's newest uploads (server: listReceived). Helps find a missing instrument or setting.
 */
export function ReceivedCard({ boat }: { boat: Boat }) {
  const query = useReceived(boat.id)
  const headingId = useId()
  const r = query.data
  const byPath = new Map<string, Received>((r?.values ?? []).map((v) => [v.path, v]))
  const has = (path: string) => byPath.has(path)
  return (
    <section className="card settings-card received" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('received.title')}</h2>
      {query.isPending ? (
        <Loading />
      ) : query.isError || !r ? (
        <p className="form-error" role="alert">
          {errorText(query.error)}
        </p>
      ) : r.records === 0 ? (
        <p className="muted">{t('received.nothing')}</p>
      ) : (
        <>
          <p className="muted">{t('received.text', { count: String(r.records), from: formatDateTime(r.from!), to: formatDateTime(r.to!) })}</p>
          {GROUPS.map((g) => (
            <Group key={g.title} title={t(g.title)} note={g.note ? t(g.note) : undefined}>
              {g.values.map((k) => {
                const v = byPath.get(k.path)
                const hint = v ? null : typeof k.hint === 'function' ? k.hint(has) : (k.hint ?? null)
                return <Row key={k.path} name={t(k.name)} received={v} total={r.records} quantity={k.quantity} hint={hint ? t(hint) : null} />
              })}
            </Group>
          ))}
          <Batteries values={r.values} total={r.records} />
          <Others values={r.values.filter((v) => !KNOWN_PATHS.has(v.path) && !BATTERY.test(v.path))} total={r.records} />
        </>
      )}
    </section>
  )
}

function Group({ title, note, children }: { title: string; note?: string | undefined; children: ReactNode }) {
  return (
    <div className="received-group">
      <h3>{title}</h3>
      <ul>{children}</ul>
      {note ? <p className="muted received-note">{note}</p> : null}
    </div>
  )
}

/** "12.3 kn", or "received" for a position; a share when it came in only part of the time. */
function shown(v: Received, quantity: Quantity | null): string {
  if (quantity === null) return t('received.yes')
  return format(quantity, central(v.latest))
}

function Row({
  name,
  received,
  total,
  quantity,
  hint,
  value,
}: {
  name: string
  received: Received | undefined
  total: number
  quantity: Quantity | null
  hint: string | null
  /** Shown instead of the received value (batteries: several values in one row). */
  value?: string
}) {
  const share = received ? Math.round((received.records / total) * 100) : 0
  return (
    <li className={received ? 'received-row' : 'received-row received-missing'}>
      <span className="received-name">{name}</span>
      <span className="received-value">
        {received ? (
          <>
            {value ?? shown(received, quantity)}
            {share < 90 ? <span className="muted"> · {t('received.share', { percent: String(share) })}</span> : null}
          </>
        ) : (
          t('received.no')
        )}
      </span>
      {hint ? <span className="received-hint">{hint}</span> : null}
    </li>
  )
}

/** One row per battery: voltage, current, state of charge. */
function Batteries({ values, total }: { values: Received[]; total: number }) {
  const ids = [...new Set(values.flatMap((v) => BATTERY.exec(v.path)?.[1] ?? []))].sort()
  const of = (id: string, field: string) => values.find((v) => v.path === `electrical.batteries.${id}.${field}`)
  return (
    <Group title={t('received.group.batteries')}>
      {ids.length === 0 ? (
        <Row name={t('received.batteries')} received={undefined} total={total} quantity={null} hint={t('received.hint.battery')} />
      ) : (
        ids.map((id) => {
          const parts = [
            ['voltage', 'voltage'],
            ['current', 'current'],
            ['capacity.stateOfCharge', 'percent'],
          ] as const
          const text = parts.flatMap(([field, q]) => {
            const v = of(id, field)
            return v ? [format(q, central(v.latest))] : []
          })
          const newest = values.filter((v) => v.path.startsWith(`electrical.batteries.${id}.`)).reduce((a, b) => Math.max(a, b.records), 0)
          return (
            <Row
              key={id}
              name={batteryName(id)}
              received={{ path: id, records: newest, lastSeen: '', latest: null }}
              total={total}
              quantity={null}
              hint={null}
              value={text.join(' · ')}
            />
          )
        })
      )}
    </Group>
  )
}

/** Paths the plugin doesn't know by name (sent by a newer plugin): listed as they are. */
function Others({ values, total }: { values: Received[]; total: number }) {
  if (!values.length) return null
  return (
    <Group title={t('received.group.other')}>
      {values.map((v) => (
        <Row key={v.path} name={v.path} received={v} total={total} quantity={null} hint={null} />
      ))}
    </Group>
  )
}
