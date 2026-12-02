import { expect } from 'vitest'
import { apiSpec, ingestOperation, ingestSpec, type Spec } from '../../src/contract.ts'

export interface HttpResult {
  status: number
  headers: Headers
  body: unknown
}

/** Asserts that a real response is one the spec declares for the operation, with matching body and headers. */
export function expectDeclaredResponse(spec: Spec, path: string, method: string, res: HttpResult): void {
  const op = spec.operation(path, method)
  const declared = spec.response(op, res.status)
  expect(declared, `${method} ${path}: status ${res.status} is not declared`).toBeDefined()
  // validate against the schema declared for the content type actually sent
  const sent = (res.headers.get('content-type') ?? '').split(';')[0]!.trim()
  if (declared!.content && Object.keys(declared!.content).length > 1) {
    expect(Object.keys(declared!.content), `${method} ${path} ${res.status}: undeclared content type ${sent}`).toContain(sent)
  }
  const media = declared!.content?.[sent] ?? (declared!.content && Object.keys(declared!.content).length === 1 ? Object.values(declared!.content)[0] : undefined)
  const schema = sent === 'application/json' || !sent ? media?.schema : undefined
  if (schema) {
    const validate = spec.compile(schema)
    expect(
      validate(res.body),
      `${method} ${path} ${res.status} body ${JSON.stringify(res.body).slice(0, 500)}: ${JSON.stringify(validate.errors)}`,
    ).toBe(true)
  }
  for (const [name, header] of Object.entries(declared!.headers ?? {})) {
    const value = res.headers.get(name)
    expect(value, `${res.status} must send ${name}`).not.toBeNull()
    if ((header.schema as { type?: string }).type === 'integer') expect(value).toMatch(/^\d+$/)
  }
}

/** Ingest responses against `contract/ingest.yaml`. */
export function expectSpecResponse(res: HttpResult): void {
  expectDeclaredResponse(ingestSpec, '/api/v1/ingest', 'post', res)
}

/** Read API responses against `contract/api.yaml`. */
export function expectApiResponse(path: string, method: string, res: HttpResult): void {
  expectDeclaredResponse(apiSpec, path, method, res)
}

/** The `twoIntervals` request example from the contract (schemaVersion 2). */
export function specExample(): {
  schemaVersion: number
  boatId: string
  sentAt: string
  records: Array<{ ts: string; intervalSeconds: number; samples: number; values: Record<string, unknown> }>
} {
  const ex = ingestOperation.requestBody!.content['application/json']!.examples!['twoIntervals']!.value
  return structuredClone(ex) as ReturnType<typeof specExample>
}
