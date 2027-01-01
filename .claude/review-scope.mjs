// Which pages of the web app a change touches, for .claude/review-walk.mjs: `affected('v0.44.0')`.
// Follows the imports of each page, the texts (i18n keys) it uses, the style sheets and the server's folders.
//   full   = something of the page's own changed: every size and theme, with measurements
//   glance = only the server behind it or parts that most pages share changed (an icon, the theme): one look on the phone
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(REPO, 'web/src')

/** Page name → its component. Names are those of `PAGES` in review-walk.mjs. */
export const COMPONENT = {
  login: 'pages/LoginPage.tsx',
  dash: 'dashboard/DashboardPage.tsx',
  tracks: 'tracks/TracksPage.tsx',
  track: 'tracks/TrackPage.tsx',
  replay: 'replay/ReplayPage.tsx',
  edit: 'tracks/TrackEditPage.tsx',
  sail: 'planned/SailTo.tsx',
  routes: 'planned/RoutesPage.tsx',
  'route-new': 'planned/DrawRoutePage.tsx',
  route: 'planned/RoutePage.tsx',
  trips: 'trips/TripsPage.tsx',
  'trip-planned': 'trips/TripPage.tsx',
  'trip-now': 'trips/TripPage.tsx',
  'trip-past': 'trips/TripPage.tsx',
  stats: 'stats/StatsPage.tsx',
  imports: 'imports/ImportsPage.tsx',
  crew: 'crew/CrewPage.tsx',
  shares: 'shares/SharesPage.tsx',
  settings: 'settings/SettingsPage.tsx',
  'share-live': 'pages/SharePage.tsx',
  'share-past': 'pages/SharePage.tsx',
  'share-planned': 'pages/SharePage.tsx',
  'share-expired': 'pages/SharePage.tsx',
  'share-track': 'pages/SharedTrackPage.tsx',
}
const ALL = Object.keys(COMPONENT)
const TRIPS = ['trips', 'trip-planned', 'trip-now', 'trip-past']
const SHARE = ALL.filter((n) => n.startsWith('share-'))
const ROUTES = ['routes', 'route-new', 'route', 'sail']

/** Style sheets that belong to some pages; the others (theme, app, touch) are shared by all. */
const STYLES = {
  'dashboard.css': ['dash', 'share-live'],
  'tracks.css': ['tracks', 'track', 'replay', 'edit', 'share-track'],
  'settings.css': ['settings', 'crew', 'shares', 'imports'],
  'trips.css': [...TRIPS, ...SHARE],
  'routes.css': ROUTES,
  'stats.css': ['stats'],
}

/** Folders of server/src → the pages that show what they make. Folders not named here are shared by all pages. */
const PASSAGE = ['dash', 'route', 'route-new', 'sail', 'trip-planned', 'track']
const SERVER = {
  weather: ['dash', 'route', 'track', 'trip-planned', 'share-live', 'share-track'],
  planned: [...ROUTES, 'dash', 'trip-planned'],
  routing: ['route-new', 'sail', 'route'],
  seamap: PASSAGE, seascape: PASSAGE, tides: PASSAGE, currents: PASSAGE, soundings: PASSAGE, registers: PASSAGE,
  tracks: ['tracks', 'track', 'replay', 'edit', 'dash', 'stats', 'share-track'],
  trips: [...TRIPS, ...SHARE],
  shares: ['shares', ...SHARE],
  stats: ['stats'],
  import: ['imports'],
  crew: ['crew'],
  live: ['dash', 'share-live'],
  ingest: ['dash'],
  boats: ['settings', 'dash'],
  auth: ['login', 'settings'],
  notify: ['settings'], phones: ['settings'], mcp: ['settings'], widget: ['settings'],
  sim: [], docs: [], types: [], export: [],
}

/** Pages of app/routes.tsx that neither the walk nor this list knows: add them to both. */
const NOT_WALKED = ['SetupPage', 'InvitePage'] // need a server without a user, an open invite
export function unknownPages() {
  const known = new Set([...Object.values(COMPONENT).map((f) => f.split('/').at(-1).replace('.tsx', '')), ...NOT_WALKED])
  const used = [...readFileSync(join(SRC, 'app/routes.tsx'), 'utf8').matchAll(/^import \{ (\w+) \} from '\.\.\/(?:[\w]+)\/(\w+)\.tsx'/gm)]
  return used.filter(([, name, file]) => name.endsWith('Page') && !known.has(file)).map(([, name]) => name)
}

const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 2 ** 20 })

const files = readdirSync(SRC, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !f.startsWith('i18n/') && !f.endsWith('.gen.ts'))
const text = new Map(files.map((f) => [f, readFileSync(join(SRC, f), 'utf8')]))

/** All files a page is made of. Not through app/routes.tsx, which knows every page. */
function parts(start) {
  const seen = new Set()
  const todo = [start]
  while (todo.length) {
    const f = todo.pop()
    if (seen.has(f) || f === 'app/routes.tsx' || !text.has(f)) continue
    seen.add(f)
    for (const [, to] of text.get(f).matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) todo.push(relative(SRC, resolve(SRC, dirname(f), to)))
  }
  return seen
}

/** Files that use one of the changed texts, also as `forecast.topic.${x}`. */
function usersOfTexts(since) {
  const keys = new Set()
  for (const line of git('diff', '-U0', since, '--', 'web/src/i18n/en.ts').split('\n')) {
    const key = /^[+-]\s+'([\w.]+)':/.exec(line)?.[1]
    if (key) keys.add(key.replace(/_(zero|one|two|few|many|other)$/, ''))
  }
  return files.filter((f) => {
    const s = text.get(f)
    const starts = [...s.matchAll(/`([\w.]+\.)\$\{/g)].map((m) => m[1])
    return [...keys].some((k) => s.includes(`'${k}'`) || starts.some((p) => k.startsWith(p)))
  })
}

/** { pages: { name: { level, why } }, untouched: [names] } for everything changed since `since`, uncommitted work included. */
export function affected(since) {
  const changed = [...git('diff', '--name-only', since).split('\n'), ...git('ls-files', '--others', '--exclude-standard').split('\n')].filter(Boolean)
  const own = Object.fromEntries(ALL.map((n) => [n, new Set()]))
  const shared = Object.fromEntries(ALL.map((n) => [n, new Set()]))
  const mark = (names, why, into = own) => {
    for (const n of names) into[n].add(why)
  }
  const made = Object.fromEntries(ALL.map((n) => [n, parts(COMPONENT[n])]))
  // a file most pages use counts only for the pages whose own folder it is in
  const source = (f, why = f) => {
    const users = ALL.filter((n) => made[n].has(f))
    const common = users.length > ALL.length / 2
    for (const n of users) (common && dirname(f) !== dirname(COMPONENT[n]) ? shared : own)[n].add(why)
  }
  for (const path of changed) {
    const [, web] = /^web\/src\/(.+)/.exec(path) ?? []
    const [, server] = /^server\/src\/(.+)/.exec(path) ?? []
    if (web?.startsWith('styles/')) mark(STYLES[web.slice(7)] ?? ALL, web, STYLES[web.slice(7)] ? own : shared)
    else if (web === 'i18n/en.ts') for (const f of usersOfTexts(since)) source(f, `texts in ${f}`)
    else if (web === 'main.tsx' || web === 'app/routes.tsx') mark(ALL, web, shared)
    else if (web && !web.endsWith('.gen.ts')) {
      if (existsSync(join(SRC, web))) source(web)
      else mark(ALL, `${web} (deleted)`, shared)
    } else if (server) mark(SERVER[server.split('/')[0]] ?? ALL, `server/${server}`, shared)
    else if (path === 'package-lock.json' || path === 'web/index.html') mark(ALL, path, shared)
  }
  const pages = {}
  for (const n of ALL) {
    if (own[n].size) pages[n] = { level: 'full', why: [...own[n]] }
    else if (shared[n].size) pages[n] = { level: 'glance', why: [...shared[n]] }
  }
  return { pages, untouched: ALL.filter((n) => !pages[n]) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { pages, untouched } = affected(process.argv[2] ?? git('describe', '--tags', '--abbrev=0').trim())
  for (const [n, p] of Object.entries(pages)) console.log(`${p.level.padEnd(6)} ${n.padEnd(14)} ${p.why.slice(0, 5).join(', ')}${p.why.length > 5 ? ` +${p.why.length - 5}` : ''}`)
  console.log('untouched:', untouched.join(', ') || 'none')
}
