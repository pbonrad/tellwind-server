import { describe, expect, it } from 'vitest'
import { checkEndpoint, isInternalAddress } from '../src/notify/endpoint.ts'

describe('push addresses (security review X5)', () => {
  it('internal addresses', () => {
    for (const a of ['10.1.2.3', '127.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::', '::1', 'fd00::1', 'fe80::1', '::ffff:192.168.1.1', '64:ff9b::10.0.0.1', 'ff02::1', 'not-an-ip']) {
      expect(isInternalAddress(a), a).toBe(true)
    }
  })

  it('public addresses', () => {
    for (const a of ['142.250.185.74', '17.253.144.10', '172.32.0.1', '100.128.0.1', '2a00:1450:4001:80b::200a', '::ffff:142.250.185.74']) {
      expect(isInternalAddress(a), a).toBe(false)
    }
  })

  it('a push service resolving to public addresses is fine', async () => {
    expect(await checkEndpoint('https://fcm.googleapis.com/fcm/send/abc', async () => ['142.250.185.74', '2a00:1450:4001:80b::200a'])).toBe('ok')
  })

  it('IP literals, local names, credentials and http are refused without a lookup', async () => {
    const never = async () => {
      throw new Error('looked up')
    }
    for (const e of ['https://8.8.8.8/x', 'https://[2001:4860::8888]/x', 'https://localhost/x', 'https://nas.local/x', 'https://router/x', 'https://box.home.arpa/x', 'https://u:p@push.example/x', 'http://push.example/x', 'nonsense']) {
      expect(await checkEndpoint(e, never), e).toBe('internal')
    }
  })

  it('a name resolving to any internal address is refused; one that does not resolve is "unresolved"', async () => {
    expect(await checkEndpoint('https://evil.example/x', async () => ['93.184.215.14', '10.0.0.5'])).toBe('internal')
    expect(await checkEndpoint('https://gone.example/x', async () => {
      throw new Error('ENOTFOUND')
    })).toBe('unresolved')
    expect(await checkEndpoint('https://empty.example/x', async () => [])).toBe('unresolved')
  })
})
