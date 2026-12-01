import { parseArgs } from 'node:util'
import { loadConfig } from './config.ts'
import { createPool, type Pool } from './db.ts'
import { readSecret as readSecretFromTerminal } from './auth/read-secret.ts'
import { deleteUser, listUsers, setPassword } from './auth/users.ts'
import { createKey, listBoats, listKeys, revokeKey, upsertBoat } from './keys.ts'
import { runMigrations } from './migrate.ts'

const USAGE = `Tellwind admin CLI

  boat add <boatId> [--name <name>]      register a boat (Signal K self id, e.g. urn:mrn:signalk:uuid:…)
  boat list
  key create <boatId> [--label <text>]   new API key (registers the boat if needed); shown ONCE
  key list [<boatId>]
  key revoke <id|prefix>                  e.g. "key revoke 3" or "key revoke tw_AbC123"
  user set-password <username>            web app login: create the user or change its password
                                          (asked twice, hidden; or piped on stdin). Logs out its sessions.
  user list
  user delete <username>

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
    options: { name: { type: 'string' }, label: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  })
  const [group, command, arg] = positionals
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
