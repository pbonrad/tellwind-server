#!/usr/bin/env node
// Checks that contract/ingest.yaml matches the plugin's openapi/ingest.yaml.
// Our copy starts with a "# Copied from ..." comment header; that header is ignored.
//
//   node scripts/contract-sync.mjs            # local ../signalk-tellwind if present, else GitHub main
//   node scripts/contract-sync.mjs --remote   # always GitHub main
//   node scripts/contract-sync.mjs --local    # only the local checkout
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export const OURS = fileURLToPath(new URL('../contract/ingest.yaml', import.meta.url))
export const LOCAL_PLUGIN = fileURLToPath(new URL('../../signalk-tellwind/openapi/ingest.yaml', import.meta.url))
export const REMOTE_PLUGIN = 'https://raw.githubusercontent.com/pbonrad/signalk-tellwind/main/openapi/ingest.yaml'

/** Drops the leading `#` comment block and normalises line endings / trailing whitespace at EOF. */
export function normalize(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let i = 0
  while (i < lines.length && lines[i].startsWith('#')) i++
  return lines.slice(i).join('\n').trimEnd() + '\n'
}

export async function readLocal() {
  try {
    return { source: LOCAL_PLUGIN, text: await readFile(LOCAL_PLUGIN, 'utf8') }
  } catch (err) {
    if (err.code === 'ENOENT') return undefined
    throw err
  }
}

export async function readRemote() {
  const res = await fetch(REMOTE_PLUGIN, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`GET ${REMOTE_PLUGIN} -> ${res.status}`)
  return { source: REMOTE_PLUGIN, text: await res.text() }
}

/** Returns the first differing line (1-based, in the normalised texts), or undefined if equal. */
export function firstDifference(a, b) {
  const x = a.split('\n')
  const y = b.split('\n')
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] !== y[i]) return { line: i + 1, ours: x[i], theirs: y[i] }
  }
  return undefined
}

export async function check(mode = 'auto') {
  const theirs = mode === 'remote' ? await readRemote() : ((await readLocal()) ?? (mode === 'local' ? undefined : await readRemote()))
  if (!theirs) throw new Error(`plugin contract not found at ${LOCAL_PLUGIN}`)
  const ours = normalize(await readFile(OURS, 'utf8'))
  return { source: theirs.source, diff: firstDifference(ours, normalize(theirs.text)) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv.includes('--remote') ? 'remote' : process.argv.includes('--local') ? 'local' : 'auto'
  try {
    const { source, diff } = await check(mode)
    if (diff) {
      console.error(`contract/ingest.yaml differs from ${source} at line ${diff.line}:`)
      console.error(`  ours:   ${diff.ours ?? '<end of file>'}`)
      console.error(`  plugin: ${diff.theirs ?? '<end of file>'}`)
      process.exit(1)
    }
    console.log(`contract/ingest.yaml matches ${source}`)
  } catch (err) {
    console.error(`contract check failed: ${err.message}`)
    process.exit(2)
  }
}
