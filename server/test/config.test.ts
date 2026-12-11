import { describe, expect, it } from 'vitest'
import { ConfigError, parseTrustProxy } from '../src/config.ts'

describe('TRUST_PROXY', () => {
  it('unset or false: no proxy', () => {
    expect(parseTrustProxy(undefined)).toBe(false)
    expect(parseTrustProxy('')).toBe(false)
    expect(parseTrustProxy('false')).toBe(false)
    expect(parseTrustProxy('0')).toBe(false)
  })

  it('a number = that many proxies in front (1 is no longer "true")', () => {
    expect(parseTrustProxy('1')).toBe(1)
    expect(parseTrustProxy(' 2 ')).toBe(2)
  })

  it('true still means every hop', () => {
    expect(parseTrustProxy('true')).toBe(true)
    expect(parseTrustProxy('Yes')).toBe(true)
  })

  it('addresses and CIDR ranges, comma-separated', () => {
    expect(parseTrustProxy('172.18.0.0/16, 10.0.0.1,::1, fd00::/8')).toEqual(['172.18.0.0/16', '10.0.0.1', '::1', 'fd00::/8'])
  })

  it('anything else is refused at start', () => {
    for (const bad of ['traefik', '10.0.0.0/33', '10.0.0.1/8/1', 'fd00::/129', '-1']) {
      expect(() => parseTrustProxy(bad), bad).toThrow(ConfigError)
    }
  })
})
