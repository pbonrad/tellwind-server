import { useEffect, useId, useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { Tabs, type TabSpec } from '../components/Tabs.tsx'
import { NotificationsCard, ServerChannelsCard, WeatherAlertCard } from './NotificationsCard.tsx'
import { knownClient, VersionLink } from '../components/Version.tsx'
import { usePageTitle } from '../app/title.ts'
import { isApiError } from '../api/client.ts'
import type { BoatWithStatus } from '../api/schema.gen.ts'
import { boatName, pickBoat, useBoats } from '../app/boats.ts'
import { AppShell } from '../components/AppShell.tsx'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDateTime, formatLastSeen, formatRelative } from '../format/time.ts'
import { i18n, t } from '../i18n/index.ts'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { AccountCard } from './AccountCard.tsx'
import { UnitsCard } from './UnitsCard.tsx'
import { CopyField } from './CopyField.tsx'
import { PhonesCard, SourceRow } from './PhonesCard.tsx'
import { BoatDetailsCard } from './BoatDetailsCard.tsx'
import { PlanningCard } from './PlanningCard.tsx'
import { useCourse } from '../planned/queries.ts'
import { RoutesKeyCard } from './RoutesKeyCard.tsx'
import { WidgetCard } from './WidgetCard.tsx'
import { McpCard } from './McpCard.tsx'
import { OnBoardCard } from '../onboard/OnBoardCard.tsx'
import { EngineCard } from './EngineCard.tsx'
import { ReceivedCard } from './ReceivedCard.tsx'
import { useApiKey, useCreateBoat, useGenerateApiKey, useLiveSettings, useRenameBoat } from './queries.ts'

const errorText = (err: unknown) => (isApiError(err) ? err.message : err instanceof Error ? err.message : String(err))

/**
 * `/settings`: the boat chosen in the header in tabs (Boat, Connections, Instruments, Notifications, Account; see SettingsTabs). A user
 * without a boat is sent here (routes.tsx, RequireBoat) and sets it up first; nothing else opens until then. On a boat
 * the user is crew on, the Boat tab has a short card; a crew member without a boat of their own can set one up there.
 */
export function SettingsPage() {
  const boats = useBoats()
  usePageTitle(t('settings.title'))
  if (boats.isPending) return <Loading />
  if (showError(boats) || boats.data === undefined) {
    return (
      <AppShell>
        <ErrorMessage error={boats.error} onRetry={() => void boats.refetch()} />
      </AppShell>
    )
  }
  const current = pickBoat(boats.data)
  return (
    <AppShell {...(current ? { boat: current, boats: boats.data } : {})}>
      {current ? <SettingsTabs boat={current} ownsBoat={boats.data.some((b) => b.role === 'owner')} /> : <SetupBoat />}
    </AppShell>
  )
}

type SettingsTab = 'boat' | 'connections' | 'instruments' | 'notifications' | 'account'

/** `?tab=connections` / `?tab=instruments` / `?tab=notifications` / `?tab=account`; the Boat tab without it. Instruments only for Signal K boats. */
function useSettingsTab(instruments: boolean): [SettingsTab, (tab: SettingsTab) => void] {
  const [params, setParams] = useSearchParams()
  const raw = params.get('tab')
  const tab: SettingsTab =
    raw === 'account' || raw === 'notifications' || raw === 'connections' || (raw === 'instruments' && instruments) ? raw : 'boat'
  return [tab, (next) => setParams(next === 'boat' ? {} : { tab: next }, { replace: true })]
}

/**
 * The boat chosen in the header (an owner has one boat; crew may be aboard others) in tabs: Boat
 * (name, details, planning speed), Connections (what talks to Tellwind: the plugin's API key or the phones, routes
 * from other apps, the widget), Instruments (what the boat sends, sailing or motoring;
 * Signal K boats), Notifications (this device's Web Push, the owner's server channels) and Account (the user's units and password, not the boat's).
 */
function SettingsTabs({ boat, ownsBoat }: { boat: BoatWithStatus; ownsBoat: boolean }) {
  useLiveSettings(boat.id)
  const signalk = boat.source === 'signalk'
  const [tab, setTab] = useSettingsTab(signalk)
  const tabs: Array<TabSpec<SettingsTab>> = [
    {
      key: 'boat',
      label: t('settings.tab.boat'),
      content: () => (
        <>
          <BoatSettings boat={boat} />
          {ownsBoat ? null : <SetupBoat embedded />}
        </>
      ),
    },
    { key: 'connections', label: t('settings.tab.connections'), content: () => <Connections boat={boat} /> },
    ...(signalk
      ? [
          {
            key: 'instruments' as const,
            label: t('settings.tab.instruments'),
            content: () => (
              <>
                <ReceivedCard boat={boat} />
                {boat.role === 'owner' ? <EngineCard boat={boat} /> : null}
              </>
            ),
          },
        ]
      : []),
    {
      key: 'notifications',
      label: t('settings.tab.notifications'),
      content: () => (
        <>
          <NotificationsCard boat={boat} />
          <WeatherAlertCard boat={boat} />
          {boat.role === 'owner' ? <ServerChannelsCard boat={boat} /> : null}
        </>
      ),
    },
    {
      key: 'account',
      label: t('settings.tab.account'),
      content: () => (
        <>
          <UnitsCard />
          <AccountCard />
          <p className="settings-version muted">
            <VersionLink />
          </p>
        </>
      ),
    },
  ]
  return (
    <section className="page settings">
      <h1>{t('settings.title')}</h1>
      <Tabs className="page-tabs" label={t('settings.title')} selected={tab} onSelect={setTab} tabs={tabs} />
    </section>
  )
}

/**
 * First visit: name the boat. The Connections tab follows, with the API key to generate.
 * `embedded`: a card on the settings page of someone who is only crew so far.
 */
function SetupBoat({ embedded = false }: { embedded?: boolean }) {
  const create = useCreateBoat()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    // the promise, not mutate's onSuccess: that is not called once the new boat has replaced this form
    create.mutateAsync(name.trim()).then(
      () => navigate('/settings?tab=connections', { replace: true }),
      () => {}, // shown below
    )
  }
  const Heading = embedded ? 'h2' : 'h1'
  const form = (
    <form className="card settings-card" onSubmit={submit}>
      <Heading>{embedded ? t('crew.ownBoatTitle') : t('setup.title')}</Heading>
      <p className="muted">{embedded ? t('crew.ownBoatText') : t('setup.text')}</p>
      <label className="field">
        <span>{t('settings.boatName')}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} autoFocus={!embedded} autoComplete="off" />
      </label>
      {create.isError ? (
        <p className="form-error" role="alert">
          {t('settings.saveFailed', { message: errorText(create.error) })}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" className={embedded ? 'button-secondary' : 'button-primary'} disabled={create.isPending || !name.trim()}>
          {t('setup.submit')}
        </button>
      </div>
    </form>
  )
  return embedded ? form : <section className="page settings">{form}</section>
}

function BoatSettings({ boat }: { boat: BoatWithStatus }) {
  if (boat.role === 'crew') {
    return (
      <>
        <CrewBoatCard boat={boat} />
        <BoatDetailsCard boat={boat} />
        <PlanningCard boat={boat} />
      </>
    )
  }
  return (
    <>
      <BoatCard boat={boat} />
      <BoatDetailsCard boat={boat} />
      <PlanningCard boat={boat} />
    </>
  )
}

/** What talks to Tellwind: where the boat's data comes from first, then each user's own keys. The API key is the owner's. */
function Connections({ boat }: { boat: BoatWithStatus }) {
  return (
    <>
      {boat.role === 'owner' ? <SourceCard boat={boat} /> : null}
      {boat.source === 'phone' ? <PhonesCard boat={boat} /> : boat.role === 'owner' ? <ApiKeyCard boat={boat} /> : null}
      {boat.source === 'signalk' ? <OnBoardCard boat={boat} /> : null}
      <RoutesKeyCard boat={boat} />
      <WidgetCard boat={boat} />
      <McpCard boat={boat} />
    </>
  )
}

/** What the boat records with, when it was last online, its Signal K link. */
function SourceCard({ boat }: { boat: BoatWithStatus }) {
  const headingId = useId()
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('settings.boatData')}</h2>
      <dl className="settings-facts">
        <SourceRow boat={boat} />
        <dt>{t('settings.lastOnline')}</dt>
        <dd>
          <LastOnline boat={boat} />
        </dd>
        {boat.source === 'signalk' ? (
          <>
            <dt>{t('settings.signalk')}</dt>
            <dd>{boat.signalkId ? <code>{boat.signalkId}</code> : <span className="muted">{t('settings.signalkPending')}</span>}</dd>
          </>
        ) : null}
      </dl>
    </section>
  )
}


/** A boat the user is crew on: its name, owner and when it was last online. */
function CrewBoatCard({ boat }: { boat: BoatWithStatus }) {
  const headingId = useId()
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{boatName(boat)}</h2>
      <p className="muted">{t('crew.youAreCrew', { owner: boat.owner ?? '—' })}</p>
      <dl className="settings-facts">
        <dt>{t('settings.lastOnline')}</dt>
        <dd>
          <LastOnline boat={boat} />
        </dd>
      </dl>
    </section>
  )
}

/** The boat's name, editable at any time. */
function BoatCard({ boat }: { boat: BoatWithStatus }) {
  const rename = useRenameBoat(boat.id)
  const [name, setName] = useState(boat.name ?? '')
  const [saved, setSaved] = useState(false)
  useEffect(() => setName(boat.name ?? ''), [boat.name])
  const changed = name.trim() !== '' && name.trim() !== (boat.name ?? '')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!changed) return
    setSaved(false)
    rename.mutate(name.trim(), { onSuccess: () => setSaved(true) })
  }
  const headingId = useId()
  const nameId = useId()
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('settings.boat')}</h2>
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor={nameId}>{t('settings.boatName')}</label>
          <div className="settings-inline">
            <input
              id={nameId}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setSaved(false)
              }}
              required
              maxLength={100}
              autoComplete="off"
            />
            <button type="submit" className="button-secondary" disabled={!changed || rename.isPending}>
              {t('settings.save')}
            </button>
          </div>
        </div>
        {rename.isError ? (
          <p className="form-error" role="alert">
            {t('settings.saveFailed', { message: errorText(rename.error) })}
          </p>
        ) : null}
        <p className="settings-saved" role="status">
          {saved ? (
            <>
              <Icon name="check" size={16} /> {t('settings.saved')}
            </>
          ) : null}
        </p>
      </form>
    </section>
  )
}

function LastOnline({ boat }: { boat: BoatWithStatus }) {
  const { state, lastSeenAt } = boat.status
  if (!lastSeenAt) return <span className="muted">{t('settings.neverOnline')}</span>
  const when = (state === 'offline' ? formatLastSeen : formatRelative)(lastSeenAt, i18n.language, new Date())
  return (
    <span title={formatDateTime(lastSeenAt)}>
      <span className={state === 'offline' ? 'settings-dot' : 'settings-dot settings-dot-online'} aria-hidden="true" />
      {state === 'offline' ? t('settings.offlineSince', { when }) : t('settings.onlineNow', { when })}
    </span>
  )
}

/** The plugin's upload key: generate only (stored hashed, shown once); a new one replaces the old. */
function ApiKeyCard({ boat }: { boat: BoatWithStatus }) {
  const key = useApiKey(boat.id)
  const generate = useGenerateApiKey(boat.id)
  const course = useCourse(boat.id)
  const [confirming, setConfirming] = useState(false)
  const [token, setToken] = useState<string>()
  const headingId = useId()
  const run = () =>
    generate.mutate(undefined, {
      onSuccess: (res) => {
        setToken(res.token)
        setConfirming(false)
      },
    })
  const current = key.data?.apiKey ?? null
  // nothing received yet: the way from installing the plugin on; later a new key only has to be entered there
  const first = !boat.status.lastSeenAt
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('settings.apiKey')}</h2>
      <p className="muted">{t('settings.apiKeyText')}</p>
      {key.isPending ? (
        <Loading />
      ) : key.isError ? (
        <p className="form-error" role="alert">
          {errorText(key.error)}
        </p>
      ) : current ? (
        <dl className="settings-facts">
          <dt>{t('settings.keyCurrent')}</dt>
          <dd>
            <code>{current.prefix}…</code>
          </dd>
          <dt>{t('settings.keyCreated')}</dt>
          <dd>{formatDateTime(current.createdAt)}</dd>
          <dt>{t('settings.keyLastUsed')}</dt>
          <dd>{current.lastUsedAt ? formatRelative(current.lastUsedAt, i18n.language, new Date()) : t('settings.keyNeverUsed')}</dd>
          {current.client ? (
            <>
              <dt>{t('settings.keyClient')}</dt>
              <dd title={current.client}>{knownClient(current.client) ?? current.client}</dd>
            </>
          ) : null}
          {course.data?.course ? (
            <>
              <dt>{t('settings.courseControl')}</dt>
              <dd>{t(course.data.course.control ? 'settings.courseOn' : 'settings.courseOff')}</dd>
            </>
          ) : null}
        </dl>
      ) : (
        <p>{t('settings.noKey')}</p>
      )}
      {key.data && key.data.activeKeys > 1 ? <p className="muted">{t('settings.severalKeys', { count: key.data.activeKeys })}</p> : null}

      {token ? <NewKey token={token} first={first} onDone={() => setToken(undefined)} /> : first && !key.isPending ? <PluginSteps first generate={!current} /> : null}

      {generate.isError && !confirming ? (
        <p className="form-error" role="alert">
          {t('settings.keyFailed', { message: errorText(generate.error) })}
        </p>
      ) : null}
      {!token ? (
        <div className="form-actions">
          <button
            type="button"
            className={current ? 'button-secondary' : 'button-primary'}
            disabled={generate.isPending || key.isPending}
            onClick={() => (current ? setConfirming(true) : run())}
          >
            <Icon name="key" size={18} />
            {current ? t('settings.keyRegenerate') : t('settings.keyGenerate')}
          </button>
        </div>
      ) : null}

      {confirming ? (
        <Dialog
          title={t('settings.keyConfirmTitle')}
          onClose={() => {
            setConfirming(false)
            generate.reset()
          }}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={() => setConfirming(false)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="button-danger" disabled={generate.isPending} onClick={run}>
                {t('settings.keyConfirm')}
              </button>
            </>
          }
        >
          <p>{t('settings.keyConfirmText')}</p>
          {generate.isError ? (
            <p className="form-error" role="alert">
              {t('settings.keyFailed', { message: errorText(generate.error) })}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </section>
  )
}

/** The new key, shown this once, with what to do with it. */
function NewKey({ token, first, onDone }: { token: string; first: boolean; onDone: () => void }) {
  return (
    <div className="settings-new-key" role="status">
      <p className="settings-new-key-title">
        <Icon name="key" size={18} /> {t('settings.newKeyTitle')}
      </p>
      <CopyField label={t('settings.apiKey')} value={token} />
      <p>{t('settings.newKeyOnce')}</p>
      <PluginSteps first={first} />
      <div className="form-actions">
        <button type="button" className="button-quiet" onClick={onDone}>
          {t('settings.newKeyDone')}
        </button>
      </div>
    </div>
  )
}

/** What to do on the boat; `first`: from installing the plugin on (sailor review H8: the steps took it for granted). `generate`: the key is still to be made. */
function PluginSteps({ first, generate = false }: { first: boolean; generate?: boolean }) {
  return (
    <>
      {first ? <h3 className="settings-steps-title">{t('settings.stepsTitle')}</h3> : null}
      <ol className="settings-steps">
        {first ? <li>{t('settings.stepInstall')}</li> : null}
        {generate ? <li>{t('settings.stepGenerate')}</li> : null}
        <li>{t('settings.step1')}</li>
        <li>
          {t('settings.step2')} <code>{window.location.origin}</code>
        </li>
        <li>{t('settings.step3')}</li>
      </ol>
      {first ? <p className="muted">{t('settings.stepWait')}</p> : null}
    </>
  )
}
