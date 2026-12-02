import { parseArgs } from 'node:util'
import { loadConfig } from './config.ts'
import { createPool, type Pool } from './db.ts'
import { readSecret as readSecretFromTerminal } from './auth/read-secret.ts'
import { deleteUser, listUsers, setPassword } from './auth/users.ts'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { deleteImport, listImports, previewImport, runImport, type ImportOptions } from './import/imports.ts'
import { clearBoatData, countBoatData } from './boat-data.ts'
import { createKey, findBoat, listBoats, listKeys, revokeKey, upsertBoat } from './keys.ts'
import { runMigrations } from './migrate.ts'

const USAGE = `Tellwind admin CLI

  boat add <boatId> [--name <name>]      register a boat (Signal K self id, e.g. urn:mrn:signalk:uuid:…)
  boat list
  boat clear <boatId> [--yes]            delete all data of a boat (snapshots, tracks, trips, share links,
                                          weather, imports); keeps the boat and its API keys.
                                          Without --yes: only shows what would be deleted.
  key create <boatId> [--label <text>]   new API key (registers the boat if needed); shown ONCE
  key list [<boatId>]
  key revoke <id|prefix>                  e.g. "key revoke 3" or "key revoke tw_AbC123"
  user set-password <username>            web app login: create the user or change its password
                                          (asked twice, hidden; or piped on stdin). Logs out its sessions.
  user list
  user delete <username>
  import preview <boatId> <file> [--from <iso>] [--to <iso>] [--min-interval <s>]
                                          what an import would do (nothing is stored)
  import run <boatId> <file> [--from …] [--to …] [--min-interval …]
                                          import GPX / GeoJSON / KML / KMZ / CSV / Tellwind JSON
  import list <boatId>
  import delete <boatId> <importId>       undo an import (its snapshots only)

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
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [group, command, arg, arg2] = positionals
  const date = (d: Date | null) => (d ? d.toISOString().replace(/\.\d{3}Z$/, 'Z') : '-')

  if (values.help || !group) {
    out(USAGE)
    return values.help ? 0 : 1
  }
  if (group === 'boat' && command === 'add' && arg) {
    const boat = await upsertBoat(pool, arg, values.name)
    out(`boat ${boat.id}: ${boat.signalkId}${boat.name ? ` (${boat.name})` : ''}`)
    return 0
  }
  if (group === 'boat' && command === 'list') {
    for (const b of await listBoats(pool)) out(`${b.id}\t${b.signalkId}\t${b.name ?? ''}`)
    return 0
  }
  if (group === 'boat' && command === 'clear' && arg) {
    // the Signal K id, or the number from `boat list`
    const boat = /^\d+$/.test(arg) ? (await listBoats(pool)).find((b) => b.id === arg) : await findBoat(pool, arg)
    if (!boat) {
      err(`unknown boat ${arg}`)
      return 1
    }
    const title = `boat ${boat.id}: ${boat.signalkId}${boat.name ? ` (${boat.name})` : ''}`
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
    await upsertBoat(pool, arg, values.name)
    const { token, key } = await createKey(pool, arg, values.label)
    out(`API key ${key.id} for ${key.boatSignalkId}${key.label ? ` (${key.label})` : ''}:`)
    out('')
    out(`  ${token}`)
    out('')
    out('Enter it in the Tellwind Logger plugin config. It is stored hashed and cannot be shown again.')
    return 0
  }
  if (group === 'key' && command === 'list') {
    out('id\tprefix\tboat\tlabel\tcreated\tlast used\trevoked')
    for (const k of await listKeys(pool, arg)) {
      out([k.id, k.prefix, k.boatSignalkId, k.label ?? '', date(k.createdAt), date(k.lastUsedAt), date(k.revokedAt)].join('\t'))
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
    for (const u of await listUsers(pool)) out(`${u.username}\tcreated ${date(u.createdAt)}`)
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
    const boat = await findBoat(pool, arg)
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
        out(`${p.fileName} (${p.format}): ${p.points.kept} snapshot(s) ${p.from ?? ''} … ${p.to ?? ''}`)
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
