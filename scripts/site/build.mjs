/**
 * The project's website (GitHub Pages), written to site/dist/:
 *
 *   npm run site [-- --preview]   # --preview: pages not written yet are only a warning
 *
 * site/pages/*.html are the bodies of the site's own pages; the guides are docs/*.md and the README's Privacy section, so
 * their text exists once. Screenshots are copied from docs/screenshots/, only those a page uses. Fails on a missing
 * screenshot and on a dead link or anchor, also of links into the README on GitHub.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Marked } from 'marked'

const ROOT = resolve(import.meta.dirname, '../..')
const SITE = join(ROOT, 'site')
const OUT = join(SITE, 'dist')
const URL_BASE = 'https://pbonrad.github.io/tellwind-server/'
const REPO = 'https://github.com/pbonrad/tellwind-server'
const PREVIEW = process.argv.includes('--preview')
const read = (path) => readFileSync(join(ROOT, path), 'utf8')

/** Guides kept in docs/ → the site's page. */
const GUIDES = { 'notifications.md': 'notifications', 'widget.md': 'widget', 'autopilot.md': 'autopilot' }

/** The stretch of coast above every page but the start page, with a track leaving it. */
const SHORE = `<svg class="shore" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
  <defs><path id="coast-g" d="M-9-9H50C47 6 42 13 35 17S25 27 17 29S6 38-9 41Z"/></defs>
  <use href="#coast-g" class="depth d3"/><use href="#coast-g" class="depth d2"/><use href="#coast-g" class="depth d1"/><use href="#coast-g" class="land"/>
</svg>
<svg class="shore small" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
  <defs><path id="coast-h" d="M-9-9H109V42C92 39 80 47 62 45S30 37-9 46Z"/></defs>
  <use href="#coast-h" class="depth d3"/><use href="#coast-h" class="depth d2"/><use href="#coast-h" class="depth d1"/><use href="#coast-h" class="land"/>
</svg>`

/** GitHub's anchor of a heading. */
const slug = (text) =>
  text.trim().toLowerCase().replace(/<[^>]*>|&[a-z#0-9]+;/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')

/** Links in the repository's Markdown: another guide → its page, anything else in the repository → GitHub. */
function target(href, dir) {
  if (/^(https?:|mailto:|#)/.test(href)) return href
  const [path, hash] = href.split('#')
  const file = join(dir, path).replaceAll('\\', '/')
  const guide = file.startsWith('docs/') && GUIDES[file.slice(5)]
  if (guide) return `{{root}}${guide}/${hash ? `#${hash}` : ''}`
  if (file.startsWith('docs/screenshots/')) return `{{root}}screenshots/${file.slice(17)}`
  return file === 'README.md' && hash ? `${REPO}#${hash}` : `${REPO}/blob/main/${file}${hash ? `#${hash}` : ''}`
}

function markdown(text, dir) {
  const seen = new Map()
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth, text: raw }) {
        const id = slug(raw.replace(/[*_`]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'))
        const n = seen.get(id) ?? 0
        seen.set(id, n + 1)
        return `<h${depth} id="${id}${n ? `-${n}` : ''}">${this.parser.parseInline(tokens)}</h${depth}>\n`
      },
    },
  })
  return marked
    .parse(text)
    .replace(/(href|src)="([^"]+)"/g, (_, attr, href) => `${attr}="${target(href, dir)}"`)
    .replace(/<table>[\s\S]*?<\/table>/g, (table) => `<div class="table" tabindex="0">${table}</div>`)
}

/** `{ title, description }` from the comment a page starts with. */
function page(file) {
  const text = readFileSync(join(SITE, 'pages', file), 'utf8')
  const head = /^<!--\s*([\s\S]*?)-->\s*/.exec(text)
  if (!head) throw new Error(`site/pages/${file}: starts with no <!-- title: … description: … -->`)
  const meta = Object.fromEntries(head[1].trim().split('\n').map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]))
  return { ...meta, body: text.slice(head[0].length) }
}

function guide(file) {
  const text = read(`docs/${file}`)
  const title = /^# (.+)$/m.exec(text)[1]
  const first = text.split('\n\n')[1].replace(/\s+/g, ' ').split(/(?<=\.) /)[0]
  return { title, description: first.replace(/[*_`]/g, ''), body: `${SHORE}\n<article class="guide">${markdown(text, 'docs')}</article>` }
}

function privacy() {
  const readme = read('README.md')
  const start = readme.indexOf('\n### Privacy\n')
  if (start < 0) throw new Error('README.md has no section "### Privacy"')
  const text = readme.slice(start + 13)
  return markdown(text.slice(0, text.search(/\n##+ /)), '')
}

/** Every screenshot gets its size, so the page does not jump while they load. */
function sizes(html, used) {
  return html.replace(/<(img|source)\b[^>]*?(?:src|srcset)="[^"]*screenshots\/([^"]+)"[^>]*>/g, (tag, kind, name) => {
    const file = join(ROOT, 'docs/screenshots', name)
    if (!existsSync(file)) throw new Error(`docs/screenshots/${name} does not exist`)
    used.add(name)
    if (kind === 'source') return tag
    const png = readFileSync(file)
    const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)]
    const width = Number(/\bwidth="(\d+)"/.exec(tag)?.[1] ?? w)
    const rest = tag.replace(/\s(width|height)="\d+"/g, '').replace(/\s*\/?>$/, '')
    return `${rest} width="${width}" height="${Math.round((width * h) / w)}"${/loading=/.test(rest) ? '' : ' loading="lazy"'}>`
  })
}

// --- build
rmSync(OUT, { recursive: true, force: true })
mkdirSync(join(OUT, 'screenshots'), { recursive: true })
const layout = readFileSync(join(SITE, 'layout.html'), 'utf8')
const pages = new Map()
for (const file of readdirSync(join(SITE, 'pages')).filter((f) => f.endsWith('.html'))) {
  const p = page(file)
  pages.set(file === 'index.html' ? '' : file.replace('.html', ''), { ...p, body: p.body.replace('{{privacy}}', () => privacy()).replace('{{shore}}', SHORE) })
}
for (const [file, name] of Object.entries(GUIDES)) pages.set(name, guide(file))

const used = new Set()
const built = new Map()
const attr = (s) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
for (const [name, p] of pages) {
  const fill = { title: attr(p.title), description: attr(p.description), url: URL_BASE + (name && `${name}/`), base: URL_BASE, name: name || 'start', body: p.body }
  const html = sizes(
    layout.replace(/\{\{(title|description|url|base|name|body)\}\}/g, (_, key) => fill[key]).replaceAll('{{root}}', name ? '../' : './'),
    used,
  ).replace(new RegExp(`(<nav[\\s\\S]*?)href="\\.\\./${name || '-'}/"`), `$1href="../${name}/" aria-current="page"`)
  mkdirSync(join(OUT, name), { recursive: true })
  writeFileSync(join(OUT, name, 'index.html'), html)
  built.set(name, html)
}
for (const name of used) cpSync(join(ROOT, 'docs/screenshots', name), join(OUT, 'screenshots', name))
cpSync(join(SITE, 'site.css'), join(OUT, 'site.css'))
cpSync(join(SITE, 'fonts'), join(OUT, 'fonts'), { recursive: true })
for (const icon of ['favicon.svg', 'apple-touch-icon.png']) cpSync(join(ROOT, 'web/public', icon), join(OUT, icon))

// --- links
const problems = []
const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))
const readmeIds = ids(markdown(read('README.md'), ''))
for (const [name, html] of built) {
  for (const [, link] of html.matchAll(/\s(?:href|src|srcset)="([^"]+)"/g)) {
    const [path, hash] = link.split('#')
    const say = (what) => problems.push(`${name || 'start'}: ${link} (${what})`)
    if (path === REPO && hash && !readmeIds.has(hash)) say('no such heading in README.md')
    if (/^(https?:|mailto:|data:)/.test(link)) continue
    const file = path ? join(OUT, name, path, path.endsWith('/') ? 'index.html' : '') : join(OUT, name, 'index.html')
    if (!existsSync(file)) say('no such page or file')
    else if (hash && file.endsWith('.html') && !ids(readFileSync(file, 'utf8')).has(hash)) say('no such anchor')
  }
}
if (problems.length) console[PREVIEW ? 'warn' : 'error']([...new Set(problems)].join('\n'))
if (problems.length && !PREVIEW) process.exit(1)
console.log(`site/dist: ${pages.size} pages, ${used.size} screenshots`)
