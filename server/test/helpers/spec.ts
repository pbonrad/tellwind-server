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
  const schema = declared!.content?.['application/json']?.schema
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

/** The `twoSnapshots` request example from the contract. */
export function specExample(): {
  schemaVersion: number
  boatId: string
  sentAt: string
  records: Array<{ ts: string; values: Record<string, unknown> }>
} {
  const ex = ingestOperation.requestBody!.content['application/json']!.examples!['twoSnapshots']!.value
  return structuredClone(ex) as ReturnType<typeof specExample>
}
