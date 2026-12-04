import { readFileSync } from 'node:fs'

/**
 * Tellwind's version, from server/package.json (next to src/ in development and to dist/ in the
 * image). Shown to logged-in users only (session), never in public answers.
 */
export const VERSION: string = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version
