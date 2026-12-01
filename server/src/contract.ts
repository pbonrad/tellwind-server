import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js'
import addFormatsModule from 'ajv-formats'
import { parse } from 'yaml'

// ajv-formats is CommonJS; under Node ESM its default import is the module object.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as (
  ajv: Ajv2020,
) => Ajv2020

export const CONTRACT_PATH = fileURLToPath(new URL('../../contract/ingest.yaml', import.meta.url))
const CONTRACT_ID = 'tellwind:contract/ingest.yaml'

/** The parsed OpenAPI document (`contract/ingest.yaml`), the source of truth for the ingest API. */
export const ingestSpec = parse(readFileSync(CONTRACT_PATH, 'utf8')) as {
  paths: Record<string, Record<string, OperationObject>>
  components: { schemas: Record<string, unknown> }
}

interface OperationObject {
  requestBody: { content: Record<string, { schema: unknown; examples?: Record<string, { value: unknown }> }> }
  responses: Record<
    string,
    { content?: Record<string, { schema: unknown }>; headers?: Record<string, { schema: unknown }> }
  >
}

/**
 * Ajv instance holding the contract's component schemas, so `$ref: '#/components/schemas/X'`
 * inside them resolves. OpenAPI 3.1 schemas are JSON Schema 2020-12.
 */
function createAjv(): Ajv2020 {
  const ajv = new Ajv2020({ allErrors: true, strict: true })
  addFormats(ajv)
  ajv.addKeyword('components')
  ajv.addSchema({ $id: CONTRACT_ID, components: ingestSpec.components }, CONTRACT_ID)
  return ajv
}

const ajv = createAjv()

/** Compiles a schema taken from the spec (it may `$ref` the spec's components). */
export function compileSpecSchema(schema: unknown): ValidateFunction {
  const ref = (schema as { $ref?: string }).$ref
  if (ref?.startsWith('#/')) return ajv.compile({ $ref: `${CONTRACT_ID}${ref}` })
  return ajv.compile(schema as object)
}

export const ingestOperation = ingestSpec.paths['/api/v1/ingest']!['post']!

export const validateIngestRequest = compileSpecSchema(
  ingestOperation.requestBody.content['application/json']!.schema,
)

/** `maxItems` of `records` in the spec. Above it the server answers 413 so the client halves its batch. */
export const MAX_RECORDS = (ingestSpec.components.schemas['IngestRequest'] as {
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
  if (e.keyword === 'oneOf') return `${at}: must be a number, null or a position object`
  return `${at}: ${e.message ?? 'invalid'}`
}
