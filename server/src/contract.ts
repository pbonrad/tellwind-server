import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js'
import addFormatsModule from 'ajv-formats'
import { parse } from 'yaml'

// ajv-formats is CommonJS; under Node ESM its default import is the module object.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as (
  ajv: Ajv2020,
) => Ajv2020

export interface OperationObject {
  parameters?: unknown[]
  requestBody?: { content: Record<string, { schema: unknown; examples?: Record<string, { value: unknown }> }> }
  responses: Record<string, ResponseObject | { $ref: string }>
}

export interface ResponseObject {
  content?: Record<string, { schema: unknown }>
  headers?: Record<string, { schema: unknown }>
}

export interface OpenApiDoc {
  paths: Record<string, Record<string, OperationObject>>
  components: { schemas: Record<string, unknown>; responses?: Record<string, ResponseObject> }
}

/** An OpenAPI document from `contract/` with an Ajv instance that resolves its `#/components/...` refs. */
export class Spec {
  readonly doc: OpenApiDoc
  readonly #ajv: Ajv2020
  readonly #id: string
  readonly #cache = new Map<string, ValidateFunction>()

  constructor(file: string) {
    const path = fileURLToPath(new URL(`../../contract/${file}`, import.meta.url))
    this.doc = parse(readFileSync(path, 'utf8')) as OpenApiDoc
    this.#id = `tellwind:contract/${file}`
    // OpenAPI 3.1 schemas are JSON Schema 2020-12.
    this.#ajv = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true })
    addFormats(this.#ajv)
    this.#ajv.addKeyword('components')
    this.#ajv.addSchema({ $id: this.#id, components: this.doc.components }, this.#id)
  }

  /** Compiles a schema taken from the document (it may `$ref` the document's components). */
  compile(schema: unknown): ValidateFunction {
    const ref = (schema as { $ref?: string }).$ref
    if (ref?.startsWith('#/')) {
      let fn = this.#cache.get(ref)
      if (!fn) {
        fn = this.#ajv.compile({ $ref: `${this.#id}${ref}` })
        this.#cache.set(ref, fn)
      }
      return fn
    }
    // An inline schema (e.g. a response wrapper) may $ref the components: point those refs at the document.
    const absolute = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(absolute)
      if (v && typeof v === 'object') {
        return Object.fromEntries(
          Object.entries(v).map(([k, x]) => [k, k === '$ref' && typeof x === 'string' && x.startsWith('#/') ? `${this.#id}${x}` : absolute(x)]),
        )
      }
      return v
    }
    return this.#ajv.compile(absolute(schema) as object)
  }

  operation(path: string, method: string): OperationObject {
    const op = this.doc.paths[path]?.[method.toLowerCase()]
    if (!op) throw new Error(`no operation ${method} ${path}`)
    return op
  }

  /** The response object for a status, with a `$ref` to `#/components/responses/...` resolved. */
  response(op: OperationObject, status: number): ResponseObject | undefined {
    const r = op.responses[String(status)]
    if (r && '$ref' in r) {
      const name = r.$ref.replace('#/components/responses/', '')
      return this.doc.components.responses?.[name]
    }
    return r
  }
}

/** The upload contract shared with the plugin. */
export const ingestSpec = new Spec('ingest.yaml')
/** The read API for the web app. */
export const apiSpec = new Spec('api.yaml')

export const ingestOperation = ingestSpec.operation('/api/v1/ingest', 'post')

export const validateIngestRequest = ingestSpec.compile(
  ingestOperation.requestBody!.content['application/json']!.schema,
)

/** `maxItems` of `records` in the spec. Above it the server answers 413 so the client halves its batch. */
export const MAX_RECORDS = (ingestSpec.doc.components.schemas['IngestRequest'] as {
  properties: { records: { maxItems: number } }
}).properties.records.maxItems

/**
 * Short human-readable form of the most specific validation error: the one deepest in the
 * document (e.g. `latitude` beats the `oneOf` around the position object).
 */
export function describeErrors(errors: ErrorObject[] | null | undefined): string {
  if (!errors?.length) return 'invalid request'
  const depth = (e: ErrorObject) => e.instancePath.split('/').length
  const deepest = Math.max(...errors.map(depth))
  const atDepth = errors.filter((e) => depth(e) === deepest)
  // Several alternatives failing at the same spot: report the `oneOf` summary, not one branch.
  const e = atDepth.find((x) => x.keyword === 'oneOf') ?? atDepth[0]!
  const at = e.instancePath || '/'
  if (e.keyword === 'additionalProperties') return `${at}: unknown property ${String(e.params.additionalProperty)}`
  if (e.keyword === 'oneOf') {
    // the only oneOf in the ingest contract: record values
    if (/^\/records\/\d+\/values\//.test(at)) return `${at}: must be a number, null or a position object`
    return `${at}: has an invalid value`
  }
  return `${at}: ${e.message ?? 'invalid'}`
}
