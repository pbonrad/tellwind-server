import { expect } from 'vitest'
import { compileSpecSchema, ingestOperation } from '../../src/contract.ts'

export interface HttpResult {
  status: number
  headers: Headers
  body: unknown
}

/** Asserts that a real ingest response is one the contract declares, with a matching body and headers. */
export function expectSpecResponse(res: HttpResult): void {
  const declared = ingestOperation.responses[String(res.status)]
  expect(declared, `status ${res.status} is not declared in contract/ingest.yaml`).toBeDefined()
  const schema = declared!.content?.['application/json']?.schema
  if (schema) {
    const validate = compileSpecSchema(schema)
    expect(validate(res.body), `${res.status} body ${JSON.stringify(res.body)}: ${JSON.stringify(validate.errors)}`).toBe(
      true,
    )
  }
  for (const [name, header] of Object.entries(declared!.headers ?? {})) {
    const value = res.headers.get(name)
    expect(value, `${res.status} must send ${name}`).not.toBeNull()
    if ((header.schema as { type?: string }).type === 'integer') expect(value).toMatch(/^\d+$/)
  }
}

/** The `twoSnapshots` request example from the contract. */
export function specExample(): {
  schemaVersion: number
  boatId: string
  sentAt: string
  records: Array<{ ts: string; values: Record<string, unknown> }>
} {
  const ex = ingestOperation.requestBody.content['application/json']!.examples!['twoSnapshots']!.value
  return structuredClone(ex) as ReturnType<typeof specExample>
}
