import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JS module shared with the CLI check
import { check, firstDifference, normalize } from '../../scripts/contract-sync.mjs'

describe('contract/ingest.yaml', () => {
  it('normalize drops only the leading comment header', () => {
    expect(normalize('# a\n# b\nopenapi: 3.1.0\n# keep\r\n')).toBe('openapi: 3.1.0\n# keep\n')
  })

  it('firstDifference reports the first differing line', () => {
    expect(firstDifference('a\nb\n', 'a\nb\n')).toBeUndefined()
    expect(firstDifference('a\nb\n', 'a\nc\n')).toEqual({ line: 2, ours: 'b', theirs: 'c' })
  })

  // Uses ../signalk-tellwind when checked out next to this repo, otherwise GitHub main.
  it('is identical to the plugin copy', async () => {
    const { source, diff } = await check()
    expect(diff, `differs from ${source}`).toBeUndefined()
  })
})

describe('contract files compile', () => {
  it('every schema of api.yaml and ingest.yaml is valid JSON Schema (Ajv strict mode)', async () => {
    const { apiSpec, ingestSpec } = await import('../src/contract.ts')
    for (const spec of [apiSpec, ingestSpec]) {
      for (const name of Object.keys(spec.doc.components.schemas)) {
        expect(() => spec.compile({ $ref: `#/components/schemas/${name}` }), name).not.toThrow()
      }
    }
  })
})
