#!/usr/bin/env node
// Generates web/src/api/schema.gen.ts from contract/api.yaml: one TypeScript type per schema in
// components.schemas, and an `Operations` map (operationId → method, path, params, query, body,
// response) that the web app's API client is typed with. Covers the JSON Schema subset the contract
// uses (type, properties, required, additionalProperties, items, enum, const, oneOf, anyOf, allOf, $ref).
//
//   node scripts/gen-api-types.mjs           write the file
//   node scripts/gen-api-types.mjs --check   exit 1 if the file is out of date (CI, web typecheck)
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const root = new URL('../', import.meta.url)
const SPEC = fileURLToPath(new URL('contract/api.yaml', root))
const OUT = fileURLToPath(new URL('web/src/api/schema.gen.ts', root))

const doc = parse(readFileSync(SPEC, 'utf8'))
const METHODS = ['get', 'put', 'post', 'delete', 'patch']
// Schema names that would shadow JavaScript globals in the generated module.
const RENAME = { Error: 'ErrorBody' }
const typeName = (n) => RENAME[n] ?? n
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/

const key = (k) => (IDENT.test(k) ? k : JSON.stringify(k))
const pad = (n) => '  '.repeat(n)
const paren = (t) => (/^[\w$'".[\]<>]+$/.test(t) || /^\{[\s\S]*\}$/.test(t) ? t : `(${t})`)
const union = (types) => [...new Set(types)].join(' | ') || 'never'

function ref(r) {
  const m = /^#\/components\/(schemas|parameters|responses)\/(.+)$/.exec(r)
  if (!m) throw new Error(`unsupported $ref ${r}`)
  return { kind: m[1], name: m[2], target: doc.components[m[1]][m[2]] }
}

function comment(text, depth) {
  if (!text) return ''
  const lines = String(text).trim().split('\n')
  if (lines.length === 1) return `${pad(depth)}/** ${lines[0].replace(/\*\//g, '*\\/')} */\n`
  return `${pad(depth)}/**\n${lines.map((l) => `${pad(depth)} * ${l.replace(/\*\//g, '*\\/')}`.trimEnd()).join('\n')}\n${pad(depth)} */\n`
}

/** TypeScript type for a JSON Schema. */
function ts(s, depth = 0) {
  if (s === true || s === undefined || (typeof s === 'object' && Object.keys(s).length === 0)) return 'unknown'
  if (s === false) return 'never'
  if (s.$ref) return typeName(ref(s.$ref).name)
  const parts = []
  if (s.const !== undefined) return JSON.stringify(s.const)
  if (s.enum) return union(s.enum.map((v) => JSON.stringify(v)))
  if (s.oneOf || s.anyOf) parts.push(union((s.oneOf ?? s.anyOf).map((x) => paren(ts(x, depth)))))
  if (s.allOf) parts.push(s.allOf.map((x) => paren(ts(x, depth))).join(' & '))
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : s.properties || s.additionalProperties ? ['object'] : []
  if (types.length) parts.push(union(types.map((t) => typeFor(t, s, depth))))
  if (!parts.length) return 'unknown'
  return parts.length === 1 ? parts[0] : parts.map(paren).join(' & ')
}

function typeFor(t, s, depth) {
  switch (t) {
    case 'string':
      return 'string'
    case 'number':
    case 'integer':
      return 'number'
    case 'boolean':
      return 'boolean'
    case 'null':
      return 'null'
    case 'array':
      return `${paren(ts(s.items, depth))}[]`
    case 'object':
      return objectType(s, depth)
    default:
      throw new Error(`unsupported type ${t}`)
  }
}

function objectType(s, depth) {
  const required = new Set(s.required ?? [])
  const props = Object.entries(s.properties ?? {})
  const extra = s.additionalProperties
  if (!props.length) {
    if (extra === false) return 'Record<string, never>'
    return `{ [key: string]: ${extra && extra !== true ? ts(extra, depth + 1) : 'unknown'} }`
  }
  const lines = props.map(
    ([k, p]) => `${comment(p.description, depth + 1)}${pad(depth + 1)}${key(k)}${required.has(k) ? '' : '?'}: ${ts(p, depth + 1)}`,
  )
  // Additional properties with a schema: listed properties must also fit it, so `unknown` is used.
  if (extra !== undefined && extra !== false) lines.push(`${pad(depth + 1)}[key: string]: unknown`)
  return `{\n${lines.join('\n')}\n${pad(depth)}}`
}

function param(p) {
  return p.$ref ? ref(p.$ref).target : p
}

function paramsType(params, where) {
  const list = params.filter((p) => p.in === where)
  if (!list.length) return '{}'
  return `{\n${list
    .map((p) => `${comment(p.description, 3)}${pad(3)}${key(p.name)}${p.required ? '' : '?'}: ${ts(p.schema, 3)}`)
    .join('\n')}\n${pad(2)}}`
}

function responseOf(op) {
  const [status, res0] = Object.entries(op.responses).find(([code]) => /^2/.test(code)) ?? []
  if (!status) return { type: 'void', kind: 'none' }
  const res = res0.$ref ? ref(res0.$ref).target : res0
  const content = res.content ?? {}
  if (content['application/json']) return { type: ts(content['application/json'].schema, 2), kind: 'json' }
  if (content['text/event-stream']) return { type: 'never', kind: 'stream' }
  if (Object.keys(content).length) return { type: 'string', kind: 'text' }
  return { type: 'void', kind: 'none' }
}

function bodyOf(op) {
  const content = op.requestBody?.content
  if (!content) return 'never'
  // a body the contract doesn't require may be left out (e.g. setHome: the boat's position instead of a picked point)
  const optional = op.requestBody.required ? '' : ' | undefined'
  if (content['application/json']) return ts(content['application/json'].schema, 2) + optional
  return 'Blob | ArrayBuffer | string' + optional
}

let out = `// Generated from contract/api.yaml by scripts/gen-api-types.mjs (npm run gen:api -w web). Do not edit.
/* eslint-disable */

`
for (const [name, schema] of Object.entries(doc.components.schemas)) {
  out += `${comment(schema.description, 0)}export type ${typeName(name)} = ${ts(schema, 0)}\n\n`
}

out += `/** Every operation of the read API, by operationId. */\nexport interface Operations {\n`
const table = []
for (const [path, item] of Object.entries(doc.paths)) {
  const shared = (item.parameters ?? []).map(param)
  for (const method of METHODS) {
    const op = item[method]
    if (!op) continue
    if (!op.operationId) throw new Error(`${method} ${path}: operationId missing`)
    const params = [...shared, ...(op.parameters ?? []).map(param)]
    const res = responseOf(op)
    table.push(`  ${op.operationId}: { method: '${method.toUpperCase()}', path: '${path}', responseKind: '${res.kind}' },`)
    out += `  ${op.operationId}: {
    method: '${method.toUpperCase()}'
    path: '${path}'
    params: ${paramsType(params, 'path')}
    query: ${paramsType(params, 'query')}
    body: ${bodyOf(op)}
    response: ${res.type}
    responseKind: '${res.kind}'
  }
`
  }
}
out += '}\n'
out += `
/** Method, path and response kind of each operation, for the API client. */
export const operations = {
${table.join('\n')}
} as const satisfies { [K in keyof Operations]: Pick<Operations[K], 'method' | 'path' | 'responseKind'> }
`

if (process.argv.includes('--check')) {
  let current = ''
  try {
    current = readFileSync(OUT, 'utf8')
  } catch {}
  if (current !== out) {
    console.error('web/src/api/schema.gen.ts is out of date: run `npm run gen:api -w web`')
    process.exit(1)
  }
} else {
  writeFileSync(OUT, out)
  console.log('wrote web/src/api/schema.gen.ts')
}
