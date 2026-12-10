import { parseArgs } from 'node:util'
import { loadConfig } from './config.ts'
import { createPool, type Pool } from './db.ts'
import { readSecret as readSecretFromTerminal } from './auth/read-secret.ts'
import { deleteUser, listUsers, ownerFor, setPassword } from './auth/users.ts'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { deleteImport, listImports, previewImport, runImport, type ImportOptions } from './import/imports.ts'
import { clearBoatData, countBoatData } from './boat-data.ts'
import { createBoat, createKeyFor, listKeys, resolveBoat, revokeKey, setBoatOwner, upsertBoat, type Boat } from './keys.ts'
import { runMigrations } from './migrate.ts'
import { parseChannel, splitUrls } from './notify/channels/index.ts'

const USAGE = `Tellwind admin CLI

  <boat> is the boat's number (from "boat list") or its Signal K self id (urn:mrn:signalk:uuid:…).
  New boats belong to a web app user: --user <name>, or the only user when there is just one.

  boat add [<signalkId>] [--name <name>] [--user <name>]
                                          register a boat; without a Signal K id, the first upload
                                          with one of its keys sets it
  boat list
  boat owner <boat> <username>           give a boat to a user (it shows up in their web app)
  boat clear <boat> [--yes]              delete all data of a boat (records, tracks, trips, share links,
                                          weather, imports); keeps the boat and its API keys.
                                          Without --yes: only shows what would be deleted.
  key create <boat> [--label <text>] [--name <name>] [--user <name>]
                                          new API key (registers a new Signal K id as a boat); shown ONCE
  key list [<boat>]
  key revoke <id|prefix>                  e.g. "key revoke 3" or "key revoke tw_AbC123"
  user set-password <username>            web app login: create the user or change its password
                                          (asked twice, hidden; or piped on stdin). Logs out its sessions.
  user list
  user delete <username>
  import preview <boat> <file> [--from <iso>] [--to <iso>] [--min-interval <s>]
                                          what an import would do (nothing is stored)
  import run <boat> <file> [--from …] [--to …] [--min-interval …]
                                          import GPX / GeoJSON / KML / KMZ / CSV / Tellwind JSON
  import list <boat>
  import delete <boat> <importId>       undo an import (its records only)
  notify test [<url>]                     send a test message to NOTIFY_URLS (or to the given ntfy / Apprise URL)

Reads DATABASE_URL from the environment.`

type Out = (line: string) => void

/** Runs one CLI command. Returns the process exit code. */
export async function runCli(
  argv: string[],
  pool: Pool,
  out: Out = console.log,
  err: Out = console.error,
  readSecret: (prompt: string) => Promise<string> = readSecretFromTerminal,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      label: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      'min-interval': { type: 'string' },
      yes: { type: 'boolean' },
      user: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [group, command, arg, arg2] = positionals
  const date = (d: Date | null) => (d ? d.toISOString().replace(/\.\d{3}Z$/, 'Z') : '-')

  if (values.help || !group) {
    out(USAGE)
    return values.help ? 0 : 1
  }
  const describe = (b: Boat) => `boat ${b.id}: ${b.signalkId ?? '(no Signal K id yet)'}${b.name ? ` (${b.name})` : ''}`
  /** The owner for a new boat; undefined (after an error message) when it can't be chosen. */
  const owner = async () => {
    const user = await ownerFor(pool, values.user)
    if (!user) err('--user <name> required: new boats belong to a web app user (see "user list"; "user set-password" creates one)')
    return user
  }

  if (group === 'boat' && command === 'add') {
    const user = await owner()
    if (!user) return 1
    const boat = arg ? await upsertBoat(pool, arg, values.name, user.id) : await createBoat(pool, user.id, values.name ?? null)
    out(`${describe(boat)}, owner ${boat.userId === user.id ? user.username : 'unchanged'}`)
    return 0
  }
  if (group === 'boat' && command === 'list') {
    const { rows } = await pool.query<{ id: string; signalk_id: string | null; name: string | null; username: string | null }>(
      'SELECT b.id::text, b.signalk_id, b.name, u.username FROM boats b LEFT JOIN users u ON u.id = b.user_id ORDER BY b.id',
    )
    out('id\tSignal K id\tname\towner')
    for (const b of rows) out([b.id, b.signalk_id ?? '-', b.name ?? '', b.username ?? '-'].join('\t'))
    return 0
  }
  if (group === 'boat' && (command === 'owner' || command === 'clear') && arg) {
    const boat = await resolveBoat(pool, arg)
    if (!boat) {
      err(`unknown boat ${arg}`)
      return 1
    }
    if (command === 'owner') {
      if (!arg2) {
        err(USAGE)
        return 1
      }
      const user = await ownerFor(pool, arg2)
      await setBoatOwner(pool, boat.id, user!.id)
      out(`${describe(boat)} now belongs to ${user!.username}`)
      return 0
    }
    const title = describe(boat)
    if (!values.yes) {
      out(`${title} has:`)
      for (const c of await countBoatData(pool, boat.id)) out(`  ${String(c.count).padStart(8)}  ${c.label}`)
      out('Nothing deleted. Run again with --yes to delete all of it (the boat and its API keys stay).')
      return 0
    }
    const deleted = await clearBoatData(pool, boat.id)
    out(`${title}: deleted`)
    for (const c of deleted) out(`  ${String(c.count).padStart(8)}  ${c.label}`)
    out('The boat and its API keys stay; new uploads start from scratch.')
    return 0
  }
  if (group === 'key' && command === 'create' && arg) {
    let boat = await resolveBoat(pool, arg)
    if (!boat) {
      if (/^\d+$/.test(arg)) {
        err(`unknown boat ${arg}`)
        return 1
      }
      const user = await owner()
      if (!user) return 1
      boat = await upsertBoat(pool, arg, values.name, user.id)
    }
    const { token, key } = await createKeyFor(pool, boat.id, values.label)
    out(`API key ${key.id} for ${describe(boat)}${key.label ? ` [${key.label}]` : ''}:`)
    out('')
    out(`  ${token}`)
    out('')
    out('Enter it in the Tellwind Logger plugin config. It is stored hashed and cannot be shown again.')
    return 0
  }
  if (group === 'key' && command === 'list') {
    out('id\tprefix\tboat\tkind\tlabel\tcreated\tlast used\trevoked')
    for (const k of await listKeys(pool, arg)) {
      out([k.id, k.prefix, k.boatSignalkId ?? `boat ${k.boatId}`, k.kind, k.label ?? '', date(k.createdAt), date(k.lastUsedAt), date(k.revokedAt)].join('\t'))
    }
    return 0
  }
  if (group === 'key' && command === 'revoke' && arg) {
    if (await revokeKey(pool, arg)) {
      out(`revoked ${arg}`)
      return 0
    }
    err(`no active key ${arg}`)
    return 1
  }
  if (group === 'user' && command === 'set-password' && arg) {
    const password = await readSecret(`Password for ${arg}: `)
    if (process.stdin.isTTY) {
      const again = await readSecret('Repeat password: ')
      if (again !== password) {
        err('passwords do not match')
        return 1
      }
    }
    const { created } = await setPassword(pool, arg, password)
    out(created ? `user ${arg} created` : `password of ${arg} changed; its sessions were logged out`)
    return 0
  }
  if (group === 'user' && command === 'list') {
    for (const u of await listUsers(pool)) out(`${u.username}\tcreated ${date(u.createdAt)}${u.disabled ? '\tdeactivated' : ''}`)
    return 0
  }
  if (group === 'user' && command === 'delete' && arg) {
    if (await deleteUser(pool, arg)) {
      out(`deleted ${arg}`)
      return 0
    }
    err(`no user ${arg}`)
    return 1
  }
  if (group === 'import' && command && arg) {
    const boat = await resolveBoat(pool, arg)
    if (!boat) {
      err(`unknown boat ${arg}`)
      return 1
    }
    if (command === 'list') {
      out('id\tfile\tformat\tfrom\tto\tnew\tduplicates\timported')
      for (const i of await listImports(pool, boat.id)) {
        out([i.id, i.fileName, i.format, i.from, i.to, i.accepted, i.duplicates, i.createdAt].join('\t'))
      }
      return 0
    }
    if (command === 'delete' && arg2) {
      if (await deleteImport(pool, boat.id, arg2)) {
        out(`import ${arg2} undone; its tracks were recomputed`)
        return 0
      }
      err(`no import ${arg2} for ${arg}`)
      return 1
    }
    if ((command === 'preview' || command === 'run') && arg2) {
      const opts: ImportOptions = {
        fileName: basename(arg2),
        ...(values.from ? { from: new Date(values.from) } : {}),
        ...(values.to ? { to: new Date(values.to) } : {}),
        ...(values['min-interval'] !== undefined ? { minIntervalSeconds: Number(values['min-interval']) } : {}),
      }
      for (const d of [opts.from, opts.to]) if (d && Number.isNaN(d.getTime())) throw new Error('--from/--to: ISO 8601 date-time')
      const data = await readFile(arg2)
      if (command === 'preview') {
        const p = await previewImport(pool, boat.id, data, opts)
        out(`${p.fileName} (${p.format}): ${p.points.kept} record(s) ${p.from ?? ''} … ${p.to ?? ''}`)
        out(`  in file ${p.points.inFile}, invalid ${p.points.invalid}, outside range ${p.points.outsideRange}, thinned ${p.points.thinned}, already stored ${p.points.alreadyStored}`)
        for (const t of p.tracks) out(`  track ${t.start} … ${t.end}  ${(t.distance / 1852).toFixed(1)} nm`)
        for (const w of p.warnings) out(`  ! ${w}`)
        return 0
      }
      const i = await runImport(pool, boat.id, data, opts)
      out(`import ${i.id}: ${i.accepted} new, ${i.duplicates} already stored (${i.from} … ${i.to})`)
      out("Tracks follow when the server's background worker runs (within a minute).")
      return 0
    }
  }
  if (group === 'notify' && command === 'test') {
    const urls = arg ? [arg] : splitUrls(process.env.NOTIFY_URLS)
    if (!urls.length) {
      err('NOTIFY_URLS is not set: nothing to test (or give a URL)')
      return 1
    }
    let failed = 0
    for (const [i, url] of urls.entries()) {
      try {
        const channel = parseChannel(url)
        await channel.send({ title: 'Tellwind test', body: 'Notifications from your Tellwind server arrive here.', priority: 'default', tags: ['white_check_mark'] })
        out(`sent: ${channel.label}`)
      } catch (e) {
        failed++
        // never the URL: it holds secrets
        err(`entry ${i + 1}: ${(e as Error).message}`)
      }
    }
    return failed ? 1 : 0
  }
  err(USAGE)
  return 1
}

if (import.meta.main) {
  const pool = createPool(loadConfig().databaseUrl)
  try {
    await runMigrations(pool)
    process.exitCode = await runCli(process.argv.slice(2), pool)
  } catch (e) {
    console.error(`error: ${(e as Error).message}`)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
