import { useId, useState, type FormEvent } from 'react'
import { useOutletContext } from 'react-router'
import { isApiError } from '../api/client.ts'
import type { BoatWithStatus, CrewMember, Invite } from '../api/schema.gen.ts'
import { boatName, isOwner } from '../app/boats.ts'
import { usePageTitle } from '../app/title.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDate, formatDateTime, formatRelative } from '../format/time.ts'
import { i18n, t, tn } from '../i18n/index.ts'
import { Loading } from '../pages/misc.tsx'
import { useCreateInvite, useCrew, useDeleteInvite, useRemoveCrew, useSetCrewActive } from './queries.ts'

const errorText = (err: unknown) => (isApiError(err) ? err.message : err instanceof Error ? err.message : String(err))

/** `/boats/:boatId/crew` (account menu, owner only): who is on the crew, open invites, inviting someone. */
export function CrewPage() {
  const boat = useOutletContext<BoatWithStatus>()
  usePageTitle(t('crew.title'), boatName(boat))
  return (
    <section className="page settings crew-page">
      <h1>{t('crew.title')}</h1>
      {isOwner(boat) ? (
        <>
          <p className="muted">{t('crew.text')}</p>
          <CrewCard boat={boat} />
        </>
      ) : (
        <p className="card empty">{t('crew.ownerOnly')}</p>
      )}
    </section>
  )
}

/**
 * The owner's crew: members (deactivate / reactivate / delete, or only "remove from boat" for an
 * account that has other boats too), open invites (withdraw) and "Invite someone" (a link, shown once).
 */
export function CrewCard({ boat }: { boat: BoatWithStatus }) {
  const crew = useCrew(boat.id)
  const [inviting, setInviting] = useState(false)
  const headingId = useId()
  return (
    <section className="card settings-card crew-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('crew.members')}</h2>
      {crew.isPending ? (
        <Loading />
      ) : crew.isError ? (
        <p className="form-error" role="alert">
          {errorText(crew.error)}
        </p>
      ) : (
        <>
          {crew.data.members.length ? (
            <ul className="crew-list">
              {crew.data.members.map((m) => (
                <Member key={m.userId} boat={boat} member={m} />
              ))}
            </ul>
          ) : (
            <p>{t('crew.empty')}</p>
          )}
          {crew.data.invites.length ? (
            <>
              <h3 className="crew-subtitle">{t('crew.invites')}</h3>
              <ul className="crew-list">
                {crew.data.invites.map((i) => (
                  <OpenInvite key={i.id} boatId={boat.id} invite={i} />
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
      <div className="form-actions">
        <button type="button" className="button-secondary" onClick={() => setInviting(true)}>
          <Icon name="plus" size={18} />
          {t('crew.invite')}
        </button>
      </div>
      {inviting ? <InviteDialog boat={boat} onClose={() => setInviting(false)} /> : null}
    </section>
  )
}

function Member({ boat, member }: { boat: BoatWithStatus; member: CrewMember }) {
  const setActive = useSetCrewActive(boat.id)
  const remove = useRemoveCrew(boat.id)
  // deactivating is confirmed only when it deletes share links; deleting / removing always
  const [confirming, setConfirming] = useState<'remove' | 'deactivate' | null>(null)
  const name = member.username
  const linksGo = member.shareLinks > 0 ? <p>{tn('crew.linksGo', member.shareLinks, { name })}</p> : null
  const deactivating = confirming === 'deactivate'
  const failed = setActive.error ?? remove.error
  return (
    <li className="crew-row">
      <Icon name="user" size={20} />
      <div className="crew-who">
        <span className="crew-name">
          {name} {member.active ? null : <span className="badge">{t('crew.deactivated')}</span>}
        </span>
        <span className="muted crew-meta">
          {t('crew.joined', { date: formatDate(member.addedAt) })} ·{' '}
          {member.lastSeenAt ? (
            <span title={formatDateTime(member.lastSeenAt)}>{t('crew.lastOnline', { when: formatRelative(member.lastSeenAt, i18n.language, new Date()) })}</span>
          ) : (
            t('crew.neverOnline')
          )}
        </span>
        {failed ? (
          <span className="form-error" role="alert">
            {t('crew.failed', { message: errorText(failed) })}
          </span>
        ) : null}
      </div>
      <div className="crew-actions">
        {member.manageable ? (
          <button
            type="button"
            className="button-quiet"
            disabled={setActive.isPending}
            title={member.active ? t('crew.deactivateHint') : undefined}
            onClick={() =>
              member.active && member.shareLinks > 0 ? setConfirming('deactivate') : setActive.mutate({ userId: member.userId, active: !member.active })
            }
          >
            {member.active ? t('crew.deactivate') : t('crew.reactivate')}
          </button>
        ) : null}
        <button type="button" className="button-quiet button-quiet-danger" onClick={() => setConfirming('remove')}>
          {member.manageable ? t('crew.delete') : t('crew.remove')}
        </button>
      </div>
      {confirming ? (
        <Dialog
          title={deactivating ? t('crew.deactivateTitle', { name }) : member.manageable ? t('crew.deleteTitle', { name }) : t('crew.removeTitle', { name })}
          onClose={() => setConfirming(null)}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={() => setConfirming(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="button-danger"
                disabled={remove.isPending || setActive.isPending}
                onClick={() =>
                  deactivating
                    ? setActive.mutate({ userId: member.userId, active: false }, { onSettled: () => setConfirming(null) })
                    : remove.mutate(member.userId, { onSettled: () => setConfirming(null) })
                }
              >
                {deactivating ? t('crew.deactivate') : member.manageable ? t('crew.delete') : t('crew.remove')}
              </button>
            </>
          }
        >
          <p>
            {deactivating
              ? t('crew.deactivateText', { name })
              : member.manageable
                ? t('crew.deleteText', { name })
                : t('crew.removeText', { name, boat: boatName(boat) })}
          </p>
          {linksGo}
        </Dialog>
      ) : null}
    </li>
  )
}

function OpenInvite({ boatId, invite }: { boatId: string; invite: Invite }) {
  const withdraw = useDeleteInvite(boatId)
  return (
    <li className="crew-row">
      <Icon name="link" size={20} />
      <div className="crew-who">
        <span className="crew-name">{invite.note ? t('crew.inviteFor', { note: invite.note }) : t('crew.inviteUnnamed')}</span>
        <span className="muted crew-meta">{t('crew.inviteUntil', { date: formatDateTime(invite.expiresAt) })}</span>
        {withdraw.isError ? (
          <span className="form-error" role="alert">
            {t('crew.failed', { message: errorText(withdraw.error) })}
          </span>
        ) : null}
      </div>
      <div className="crew-actions">
        <button type="button" className="button-quiet" disabled={withdraw.isPending} onClick={() => withdraw.mutate(invite.id)}>
          {t('crew.withdraw')}
        </button>
      </div>
    </li>
  )
}

/** For whom (optional) → Create link → the link, shown once, with Copy. */
function InviteDialog({ boat, onClose }: { boat: BoatWithStatus; onClose: () => void }) {
  const create = useCreateInvite(boat.id)
  const [note, setNote] = useState('')
  const [copied, setCopied] = useState(false)
  const noteId = useId()
  const linkId = useId()
  const link = create.data?.url
  const submit = (e: FormEvent) => {
    e.preventDefault()
    create.mutate(note.trim())
  }
  const copy = async () => {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      // no clipboard (http, permissions): the field is selected for copying by hand
      ;(document.getElementById(linkId) as HTMLInputElement | null)?.select()
    }
  }
  return (
    <Dialog
      title={t('crew.inviteTitle')}
      className="dialog-wide"
      onClose={onClose}
      actions={
        link ? (
          <button type="button" className="button-primary" onClick={onClose}>
            {t('common.close')}
          </button>
        ) : (
          <>
            <button type="button" className="button-quiet" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" form={noteId + '-form'} className="button-primary" disabled={create.isPending}>
              {t('crew.createLink')}
            </button>
          </>
        )
      }
    >
      <p>{t('crew.inviteText', { boat: boatName(boat) })}</p>
      {link ? (
        <div className="settings-new-key" role="status">
          <label className="settings-new-key-title" htmlFor={linkId}>
            <Icon name="link" size={18} /> {t('crew.link')}
          </label>
          <div className="settings-inline">
            <input id={linkId} className="settings-token" value={link} readOnly onFocus={(e) => e.target.select()} spellCheck={false} />
            <button type="button" className="button-secondary" onClick={() => void copy()}>
              <Icon name={copied ? 'check' : 'copy'} size={18} />
              {copied ? t('settings.copied') : t('settings.copy')}
            </button>
          </div>
          <p>{t('crew.linkOnce')}</p>
        </div>
      ) : (
        <form id={noteId + '-form'} onSubmit={submit}>
          <div className="field">
            <label htmlFor={noteId}>{t('crew.note')}</label>
            <input id={noteId} value={note} maxLength={100} autoComplete="off" aria-describedby={noteId + '-hint'} onChange={(e) => setNote(e.target.value)} />
          </div>
          <p className="field-hint muted" id={noteId + '-hint'}>
            {t('crew.noteHint')}
          </p>
          {create.isError ? (
            <p className="form-error" role="alert">
              {t('crew.failed', { message: errorText(create.error) })}
            </p>
          ) : null}
        </form>
      )}
    </Dialog>
  )
}
